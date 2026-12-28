<?php
// Vault remote approval: message relay (deploy as api/relay.php next to remote/web).
// Behavior mirrors remote/relay/mock.mjs exactly. PHP 8.1+, no framework.
declare(strict_types=1);

const RELAY_MAX_RAW = 20000;
const RELAY_MAX_BODY = 16384;
const RELAY_MAILBOX_MAX = 50;
const RELAY_RECV_MAX = 20;
const RELAY_MSG_TTL_MS = 600000;
const RELAY_PAIR_IDLE_S = 2592000; // 30 days
const RELAY_UNUSED_MS = 3600000; // a slot never used after it was opened
const RELAY_RATE_MAX = 20;
const RELAY_RATE_WINDOW_MS = 3600000;
const RELAY_MAX_PAIRS = 1000;
const RELAY_MAX_DEPTH = 16;
const RELAY_JSON_FLAGS = JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_LINE_TERMINATORS;

const RELAY_ERRORS = [
    'invalid' => 'Invalid request.',
    'unauthorized' => 'Unauthorized.',
    'too_large' => 'Request too large.',
    'mailbox_full' => 'Mailbox full.',
    'rate_limited' => 'Rate limited.',
    'exists' => 'Already exists.',
    'not_found' => 'Not found.',
    'method_not_allowed' => 'Method not allowed.',
    'server_error' => 'Server error.',
];

ini_set('display_errors', '0');
header('Content-Type: application/json');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function out(int $status, array $data): never
{
    http_response_code($status);
    echo json_encode($data, RELAY_JSON_FLAGS);
    exit;
}

function fail(int $status, string $code): never
{
    out($status, ['error' => ['code' => $code, 'message' => RELAY_ERRORS[$code]]]);
}

function now_ms(): int
{
    return (int) floor(microtime(true) * 1000);
}

function b64u_encode(string $bin): string
{
    return rtrim(strtr(base64_encode($bin), '+/', '-_'), '=');
}

function b64u_decode(string $s): ?string
{
    if (preg_match('/\A[A-Za-z0-9_-]+\z/', $s) !== 1) {
        return null;
    }
    $b64 = strtr($s, '-_', '+/');
    $b64 .= str_repeat('=', (4 - strlen($b64) % 4) % 4);
    $bin = base64_decode($b64, true);
    return $bin === false ? null : $bin;
}

function valid_id(mixed $v): bool
{
    return is_string($v) && preg_match('/\A[A-Za-z0-9_-]{22}\z/', $v) === 1;
}

function valid_hash(mixed $v): bool
{
    return is_string($v) && preg_match('/\A[A-Za-z0-9_-]{43}\z/', $v) === 1;
}

function valid_to(mixed $v): bool
{
    return is_string($v) && ($v === 'vault' || $v === 'phone');
}

function query_string_param(string $name): ?string
{
    $v = $_GET[$name] ?? null;
    return is_string($v) ? $v : null;
}

function read_json_object(): stdClass
{
    $len = $_SERVER['CONTENT_LENGTH'] ?? null;
    if ($len !== null && ctype_digit((string) $len) && (int) $len > RELAY_MAX_RAW) {
        fail(413, 'too_large');
    }
    $in = fopen('php://input', 'rb');
    $raw = $in === false ? '' : stream_get_contents($in, RELAY_MAX_RAW + 1);
    if (!is_string($raw)) {
        $raw = '';
    }
    if (strlen($raw) > RELAY_MAX_RAW) {
        fail(413, 'too_large');
    }
    if ($raw === '') {
        fail(400, 'invalid');
    }
    $data = json_decode($raw, false, RELAY_MAX_DEPTH);
    if (!($data instanceof stdClass)) {
        fail(400, 'invalid');
    }
    return $data;
}

// ---------- storage ----------

function data_dir(): string
{
    return dirname(__DIR__, 2) . '/vault-relay-data';
}

function ensure_dir(string $p): void
{
    if (!is_dir($p)) {
        @mkdir($p, 0700, true);
    }
    if (!is_dir($p)) {
        throw new RuntimeException('storage');
    }
    @chmod($p, 0700);
}

function pair_dir(string $id): string
{
    return data_dir() . '/pairs/' . $id; // $id is validated by callers
}

// The data folder sits outside the site; should a server still reach it, this refuses every request.
function protect_dir(string $p): void
{
    $path = $p . '/.htaccess';
    if (is_file($path)) {
        return;
    }
    write_atomic($path, "<IfModule mod_authz_core.c>\n    Require all denied\n</IfModule>\n"
        . "<IfModule !mod_authz_core.c>\n    Order deny,allow\n    Deny from all\n</IfModule>\n");
    @chmod($path, 0644);
}

function write_atomic(string $path, string $content): void
{
    $tmp = dirname($path) . '/.tmp-' . bin2hex(random_bytes(6));
    if (file_put_contents($tmp, $content) === false) {
        @unlink($tmp);
        throw new RuntimeException('write');
    }
    @chmod($tmp, 0600);
    if (!rename($tmp, $path)) {
        @unlink($tmp);
        throw new RuntimeException('rename');
    }
}

function read_json_file(string $path): mixed
{
    $s = @file_get_contents($path);
    return $s === false ? null : json_decode($s, false, 32);
}

/** @return resource|null */
function lock_file(string $path)
{
    $h = @fopen($path, 'c');
    if ($h === false) {
        return null;
    }
    @chmod($path, 0600);
    if (!flock($h, LOCK_EX)) {
        fclose($h);
        return null;
    }
    return $h;
}

function rmtree(string $d): void
{
    $items = @scandir($d);
    if ($items === false) {
        return;
    }
    foreach ($items as $i) {
        if ($i === '.' || $i === '..') {
            continue;
        }
        $p = $d . '/' . $i;
        if (is_dir($p) && !is_link($p)) {
            rmtree($p);
        } else {
            @unlink($p);
        }
    }
    @rmdir($d);
}

/** @return string[] message file names, oldest first */
function list_messages(string $dir): array
{
    $items = @scandir($dir);
    if ($items === false) {
        return [];
    }
    $names = [];
    foreach ($items as $i) {
        if (preg_match('/\A\d{19}-[0-9a-f]{8}\.json\z/', $i) === 1) {
            $names[] = $i;
        }
    }
    sort($names, SORT_STRING);
    return $names;
}

function msg_at(string $name): int
{
    return (int) substr($name, 0, 13);
}

function sweep_messages(string $pd, int $now): void
{
    foreach (['vault', 'phone'] as $to) {
        foreach (list_messages($pd . '/' . $to) as $name) {
            if ($now - msg_at($name) > RELAY_MSG_TTL_MS) {
                @unlink($pd . '/' . $to . '/' . $name);
            }
        }
    }
}

/** Opened, never used with its token, and older than an hour. A slot without the mark was opened before the mark existed: it may be a paired phone's. */
function unused_expired(mixed $meta, int $now): bool
{
    return $meta instanceof stdClass && isset($meta->used, $meta->created) && $meta->used === false && is_int($meta->created)
        && $now - $meta->created > RELAY_UNUSED_MS;
}

function list_pair_ids(): array
{
    $items = @scandir(data_dir() . '/pairs');
    $ids = [];
    if ($items !== false) {
        foreach ($items as $i) {
            if (valid_id($i)) {
                $ids[] = $i;
            }
        }
    }
    return $ids;
}

/** Opportunistic sweep: unused and idle pairs, expired messages, stale rate files. */
function sweep_all(int $now): void
{
    foreach (list_pair_ids() as $id) {
        $pd = pair_dir($id);
        $meta = $pd . '/meta.json';
        $mt = @filemtime($meta);
        if ($mt !== false && intdiv($now, 1000) - $mt > RELAY_PAIR_IDLE_S) {
            rmtree($pd);
        } elseif ($mt !== false) {
            if (unused_expired(read_json_file($meta), $now)) {
                // read again under the lock: a first use may be marking it right now
                $h = lock_file($pd . '/lock');
                if ($h !== null) {
                    if (unused_expired(read_json_file($meta), $now)) {
                        rmtree($pd);
                    }
                    fclose($h);
                }
            } else {
                sweep_messages($pd, $now);
            }
        } else {
            $dt = @filemtime($pd);
            if ($dt !== false && !file_exists($meta) && intdiv($now, 1000) - $dt > intdiv(RELAY_UNUSED_MS, 1000)) {
                rmtree($pd); // what an interrupted open or close left behind
            }
        }
    }
    $rateDir = data_dir() . '/rate';
    $items = @scandir($rateDir);
    if ($items !== false) {
        foreach ($items as $i) {
            if (preg_match('/\A[0-9a-f]{64}\.json\z/', $i) === 1) {
                $mt = @filemtime($rateDir . '/' . $i);
                if ($mt !== false && intdiv($now, 1000) - $mt > intdiv(RELAY_RATE_WINDOW_MS, 1000)) {
                    @unlink($rateDir . '/' . $i);
                }
            }
        }
    }
}

// ---------- auth ----------

function token_ok(string $accessHash, mixed $token): bool
{
    if (!valid_hash($token)) {
        return false;
    }
    $bin = b64u_decode($token);
    if ($bin === null) {
        return false;
    }
    return hash_equals($accessHash, b64u_encode(hash('sha256', $bin, true)));
}

/**
 * Locks the pair and checks the token. Unknown pair and bad token both give 401.
 * @return array{0: resource, 1: string} lock handle and pair directory
 */
function lock_authed_pair(string $id): array
{
    $pd = pair_dir($id);
    if (!is_file($pd . '/meta.json')) {
        fail(401, 'unauthorized');
    }
    $h = lock_file($pd . '/lock');
    if ($h === null) {
        clearstatcache();
        if (!is_file($pd . '/meta.json')) {
            fail(401, 'unauthorized'); // closed in between
        }
        fail(500, 'server_error'); // the slot exists: 401 would make the service forget the phone
    }
    $meta = read_json_file($pd . '/meta.json'); // re-read under the lock (close may have raced)
    clearstatcache();
    if ($meta === null && is_file($pd . '/meta.json')) {
        fclose($h);
        fail(500, 'server_error'); // the slot exists and could not be read
    }
    $token = $_SERVER['HTTP_X_RELAY_TOKEN'] ?? '';
    if (!($meta instanceof stdClass) || !isset($meta->accessHash) || !is_string($meta->accessHash)
        || !token_ok($meta->accessHash, $token)) {
        fclose($h);
        fail(401, 'unauthorized');
    }
    if (unused_expired($meta, now_ms())) {
        rmtree($pd);
        fclose($h);
        fail(401, 'unauthorized');
    }
    if (($meta->used ?? null) !== true) {
        $meta->used = true;
        write_atomic($pd . '/meta.json', json_encode($meta));
    }
    return [$h, $pd];
}

// ---------- client network ----------

/** What the rate limit counts: an IPv4 address, the first 64 bits of an IPv6 one; an IPv4-mapped address counts as its IPv4. */
function client_network(string $address): string
{
    $bin = @inet_pton($address);
    if ($bin === false) {
        return 'unknown'; // one shared bucket
    }
    if (strlen($bin) === 16) {
        $bin = str_starts_with($bin, str_repeat("\0", 10) . "\xff\xff") ? substr($bin, 12) : substr($bin, 0, 8);
    }
    return bin2hex($bin);
}

// ---------- operations ----------

function op_open(): never
{
    $data = read_json_object();
    $pairId = $data->pairId ?? null;
    $accessHash = $data->accessHash ?? null;
    if (!valid_id($pairId) || !valid_hash($accessHash)) {
        fail(400, 'invalid');
    }
    $base = data_dir();
    ensure_dir($base);
    protect_dir($base);
    ensure_dir($base . '/pairs');
    ensure_dir($base . '/rate');
    $lock = lock_file($base . '/open.lock');
    if ($lock === null) {
        throw new RuntimeException('lock');
    }
    $now = now_ms();
    sweep_all($now);

    // salted hash of the client's network; the address is never stored
    $saltFile = $base . '/salt';
    $salt = @file_get_contents($saltFile);
    if ($salt === false || strlen($salt) !== 32) {
        $salt = random_bytes(32);
        write_atomic($saltFile, $salt);
    }
    $ip = (string) ($_SERVER['REMOTE_ADDR'] ?? '');
    $rateFile = $base . '/rate/' . hash_hmac('sha256', client_network($ip), $salt) . '.json';
    $list = [];
    $stored = read_json_file($rateFile);
    if (is_array($stored)) {
        foreach ($stored as $x) {
            if (is_int($x) && $now - $x < RELAY_RATE_WINDOW_MS) {
                $list[] = $x;
            }
        }
    }
    if (count($list) >= RELAY_RATE_MAX) {
        fail(429, 'rate_limited');
    }
    $list[] = $now;
    write_atomic($rateFile, json_encode($list));

    if (count(list_pair_ids()) >= RELAY_MAX_PAIRS) {
        fail(429, 'rate_limited');
    }
    $pd = pair_dir($pairId);
    if (is_file($pd . '/meta.json')) {
        fail(409, 'exists');
    }
    ensure_dir($pd);
    ensure_dir($pd . '/vault');
    ensure_dir($pd . '/phone');
    write_atomic($pd . '/meta.json', json_encode(['accessHash' => $accessHash, 'created' => $now, 'used' => false]));
    out(201, ['ok' => true]);
}

function op_send(): never
{
    $data = read_json_object();
    $pairId = $data->pairId ?? null;
    $to = $data->to ?? null;
    $body = $data->body ?? null;
    if (!valid_id($pairId) || !valid_to($to) || !($body instanceof stdClass)) {
        fail(400, 'invalid');
    }
    [$h, $pd] = lock_authed_pair($pairId);
    $now = now_ms();
    sweep_messages($pd, $now);
    $encoded = json_encode($body, RELAY_JSON_FLAGS);
    if ($encoded === false || strlen($encoded) > RELAY_MAX_BODY) {
        fclose($h);
        fail(413, 'too_large');
    }
    if (count(list_messages($pd . '/' . $to)) >= RELAY_MAILBOX_MAX) {
        fclose($h);
        fail(429, 'mailbox_full');
    }
    $t = microtime(true);
    $sub = (int) (($t - floor($t)) * 1000000);
    $id = sprintf('%013d%06d', $now, $sub) . '-' . bin2hex(random_bytes(4));
    ensure_dir($pd . '/' . $to);
    write_atomic($pd . '/' . $to . '/' . $id . '.json', json_encode(['id' => $id, 'at' => $now, 'body' => $body], RELAY_JSON_FLAGS));
    @touch($pd . '/meta.json');
    fclose($h);
    out(200, ['ok' => true, 'id' => $id]);
}

function op_recv(): never
{
    $pairId = query_string_param('pairId');
    $to = query_string_param('to');
    if (!valid_id($pairId) || !valid_to($to)) {
        fail(400, 'invalid');
    }
    [$h, $pd] = lock_authed_pair($pairId);
    $now = now_ms();
    sweep_messages($pd, $now);
    $messages = [];
    foreach (list_messages($pd . '/' . $to) as $name) {
        if (count($messages) >= RELAY_RECV_MAX) {
            break;
        }
        $path = $pd . '/' . $to . '/' . $name;
        $m = read_json_file($path);
        @unlink($path);
        if ($m instanceof stdClass && isset($m->id, $m->at) && property_exists($m, 'body')) {
            $messages[] = ['id' => $m->id, 'at' => $m->at, 'body' => $m->body];
        }
    }
    @touch($pd . '/meta.json');
    fclose($h);
    out(200, ['messages' => $messages]);
}

function op_close(): never
{
    $data = read_json_object();
    $pairId = $data->pairId ?? null;
    if (!valid_id($pairId)) {
        fail(400, 'invalid');
    }
    [$h, $pd] = lock_authed_pair($pairId);
    rmtree($pd);
    fclose($h);
    out(200, ['ok' => true]);
}

// ---------- dispatch ----------

try {
    $ops = ['open' => 'POST', 'send' => 'POST', 'close' => 'POST', 'recv' => 'GET'];
    $op = query_string_param('op');
    if ($op === null || !array_key_exists($op, $ops)) {
        fail(404, 'not_found');
    }
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== $ops[$op]) {
        fail(405, 'method_not_allowed');
    }
    match ($op) {
        'open' => op_open(),
        'send' => op_send(),
        'recv' => op_recv(),
        'close' => op_close(),
    };
} catch (Throwable $e) {
    fail(500, 'server_error');
}
