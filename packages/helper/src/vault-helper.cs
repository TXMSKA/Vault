// Vault's native helper. One verb per run, one JSON line each way. The SSH listener stays up for the service's lifetime.
// Built by scripts/build-helper.mjs with the .NET Framework 4 compiler (C# 5). A failure exits non-zero with a fixed word on stderr and never echoes a value.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;
using Windows.Security.Credentials.UI;

// The file properties Windows shows. scripts/build-helper.mjs replaces the two versions below with the version in the root package.json.
[assembly: AssemblyProduct("Vault")]
[assembly: AssemblyVersion("0.0.0.0")]
[assembly: AssemblyFileVersion("0.0.0.0")]

// Desktop verification needs the host HWND, rather than a UWP CoreWindow.
[ComImport, Guid("39E050C3-4E74-441A-8DC0-B81104DF949C"), InterfaceType(ComInterfaceType.InterfaceIsIInspectable)]
interface IUserConsentVerifierInterop {
  [return: MarshalAs(UnmanagedType.IInspectable)]
  object RequestVerificationForWindowAsync(IntPtr window, IntPtr message, ref Guid iid);
}

sealed class Refused : Exception { }

static class VaultHelper {
  const int Cap = 65536;
  const string SystemSid = "S-1-5-18", AdministratorsSid = "S-1-5-32-544";

  [DllImport("combase.dll")] static extern int RoInitialize(uint type);
  [DllImport("combase.dll")] static extern void RoUninitialize();
  [DllImport("combase.dll", PreserveSig = false)] static extern void WindowsCreateString([MarshalAs(UnmanagedType.LPWStr)] string value, int length, out IntPtr result);
  [DllImport("combase.dll", PreserveSig = false)] static extern void WindowsDeleteString(IntPtr value);
  [DllImport("combase.dll", PreserveSig = false)] static extern void RoGetActivationFactory(IntPtr name, ref Guid iid, [MarshalAs(UnmanagedType.IInspectable)] out object factory);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr SendMessageTimeout(IntPtr window, uint message, UIntPtr wparam, string lparam, uint flags, uint timeout, out UIntPtr result);
  [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr owner);
  [DllImport("user32.dll")] static extern bool CloseClipboard();
  [DllImport("user32.dll")] static extern bool EmptyClipboard();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormat(string name);
  [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint format);
  [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint format);
  [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr memory);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr memory);
  [DllImport("user32.dll")] static extern IntPtr SetClipboardData(uint format, IntPtr memory);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr memory);
  [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr memory);

  [STAThread]
  static int Main(string[] args) {
    byte[] output = null;
    try {
      if (args.Length == 2 && args[0] == "ssh-agent") return Serve(args[1]);
      if (args.Length != 1) throw new Refused();
      output = new UTF8Encoding(false).GetBytes(Dispatch(args[0]) + "\n");
      Stream stdout = Console.OpenStandardOutput(); stdout.Write(output, 0, output.Length); stdout.Flush();
      return 0;
    }
    catch (Refused) { Console.Error.Write("invalid"); return 2; }
    catch (Exception) { Console.Error.Write("failed"); return 1; }
    finally { if (output != null) Array.Clear(output, 0, output.Length); }
  }

  [StructLayout(LayoutKind.Sequential)]
  struct Attributes { public int size; public IntPtr descriptor; public int inherit; }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern SafePipeHandle CreateNamedPipe(string name, uint open, uint mode, int instances, int output, int input, int timeout, ref Attributes attributes);
  [DllImport("kernel32.dll")] static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out uint pid);
  [DllImport("kernel32.dll")] static extern SafeProcessHandle OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(SafeProcessHandle process, uint flags, StringBuilder path, ref int size);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(SafeProcessHandle handle, int milliseconds);
  [DllImport("kernel32.dll")] static extern bool PeekNamedPipe(SafePipeHandle pipe, IntPtr buffer, int size, IntPtr read, IntPtr available, IntPtr left);

  // The managed constructor lacks both FIRST_PIPE_INSTANCE and REJECT_REMOTE_CLIENTS.
  static NamedPipeServerStream Listen(string name, byte[] descriptor, bool first) {
    const uint duplex = 3, exclusive = 0x80000, local = 8;
    GCHandle pinned = GCHandle.Alloc(descriptor, GCHandleType.Pinned);
    try {
      Attributes attributes = new Attributes { size = Marshal.SizeOf(typeof(Attributes)), descriptor = pinned.AddrOfPinnedObject() };
      SafePipeHandle handle = CreateNamedPipe(name, first ? duplex | exclusive : duplex, local, 255, Cap, Cap, 0, ref attributes);
      if (handle.IsInvalid) {
        int error = Marshal.GetLastWin32Error(); handle.Dispose();
        if (first && (error == 5 || error == 231 || error == 183)) return null;
        throw new IOException();
      }
      return new NamedPipeServerStream(PipeDirection.InOut, false, false, handle);
    } finally { pinned.Free(); }
  }

  // The next instance of a name already held, tried for about two seconds.
  static NamedPipeServerStream Again(string name, byte[] descriptor) {
    for (int attempt = 0; ; attempt++) {
      try { return Listen(name, descriptor, false); }
      catch (Exception) { if (attempt == 19) throw; Thread.Sleep(100); }
    }
  }

  static int Serve(string name) {
    if (!System.Text.RegularExpressions.Regex.IsMatch(name, @"\A\\\\\.\\pipe\\[A-Za-z0-9_.-]{1,240}\z")) throw new Refused();
    PipeSecurity acl = new PipeSecurity(); acl.SetAccessRuleProtection(true, false);
    using (WindowsIdentity identity = WindowsIdentity.GetCurrent()) {
      acl.SetOwner(identity.User);
      acl.AddAccessRule(new PipeAccessRule(identity.User, PipeAccessRights.FullControl, AccessControlType.Allow));
    }
    byte[] descriptor = acl.GetSecurityDescriptorBinaryForm();
    NamedPipeServerStream next = Listen(name, descriptor, true);
    if (next == null) return 32;
    Console.WriteLine("{\"ready\":true}");
    // Each waiting client holds a thread: with fewer ready than slots, one past the processor count would wait up to a second for its own.
    int workers, ports; ThreadPool.GetMinThreads(out workers, out ports); ThreadPool.SetMinThreads(Math.Max(workers, 40), ports);
    // Keep one instance listening even while earlier clients wait for an unlock or approval.
    Thread listener = new Thread(delegate() {
      try {
        // The slots live as long as the process: a worker may give one back at any time.
        Semaphore slots = new Semaphore(32, 32);
        for (;;) {
          slots.WaitOne();
          NamedPipeServerStream client = next;
          try { client.WaitForConnection(); }
          catch (Exception error) {
            // The client left before it was taken (ERROR_NO_DATA); any other failure waits a moment, so that a lasting one is no busy loop. The next instance exists before this one goes, so the name is never free for another program.
            if (Marshal.GetHRForException(error) != unchecked((int)0x800700E8)) Thread.Sleep(100);
            next = Again(name, descriptor); client.Dispose(); slots.Release(); continue;
          }
          next = Again(name, descriptor);
          ThreadPool.QueueUserWorkItem(delegate {
            try { using (client) Relay(client); } catch (Exception) { }
            finally { try { slots.Release(); } catch (Exception) { } }
          });
        }
      } catch (Exception) { Environment.Exit(1); }
    });
    listener.IsBackground = true; listener.Start();
    // On service exit stdin closes and the background threads leave with this process.
    string line;
    while ((line = Console.ReadLine()) != null) {
      Dictionary<string, string> fields = Parse(line);
      lock (pending) {
        Answer answer;
        if (!pending.TryGetValue(fields["id"], out answer)) continue;
        answer.data = Convert.FromBase64String(fields["packet"]); answer.ready.Set();
      }
    }
    return 0;
  }

  static string ProgramName(string path) {
    string file = Path.GetFileName(path);
    if (file.Equals("ssh.exe", StringComparison.OrdinalIgnoreCase)) return "OpenSSH";
    if (file.Equals("git.exe", StringComparison.OrdinalIgnoreCase)) return "Git";
    try {
      string description = System.Diagnostics.FileVersionInfo.GetVersionInfo(path).FileDescription;
      if (!string.IsNullOrWhiteSpace(description)) return Message(description.Trim());
    } catch (Exception) { }
    return file;
  }

  static byte[] ReadBytes(Stream stream, int length) {
    byte[] buffer = new byte[length];
    for (int offset = 0; offset < length;) {
      int read = stream.Read(buffer, offset, length - offset);
      if (read == 0) throw new EndOfStreamException();
      offset += read;
    }
    return buffer;
  }

  sealed class Answer { public AutoResetEvent ready = new AutoResetEvent(false); public byte[] data; }
  static readonly Dictionary<string, Answer> pending = new Dictionary<string, Answer>();
  static long sequence;
  static void Relay(NamedPipeServerStream client) {
    uint pid;
    if (!GetNamedPipeClientProcessId(client.SafePipeHandle, out pid)) throw new Refused();
    const uint queryLimited = 0x1000, synchronize = 0x100000, alive = 258;
    using (SafeProcessHandle process = OpenProcess(queryLimited | synchronize, false, pid)) {
      StringBuilder path = new StringBuilder(32768); int size = path.Capacity;
      if (process.IsInvalid || !QueryFullProcessImageName(process, 0, path, ref size)) throw new Refused();
      string program = "\"path\":" + Quote(path.ToString()) + ",\"app\":" + Quote(ProgramName(path.ToString()));
      for (;;) {
        byte[] header = ReadBytes(client, 4);
        int length = (header[0] << 24) | (header[1] << 16) | (header[2] << 8) | header[3];
        if (length < 1 || length > 256 * 1024) throw new Refused();
        byte[] packet = ReadBytes(client, length);
        if (WaitForSingleObject(process, 0) != alive) throw new Refused();
        string id = Interlocked.Increment(ref sequence).ToString(CultureInfo.InvariantCulture);
        Answer answer = new Answer();
        using (answer.ready) {
          lock (pending) pending.Add(id, answer);
          try {
            Console.WriteLine("{" + program + ",\"id\":\"" + id + "\",\"packet\":\"" + Convert.ToBase64String(packet) + "\"}");
            Array.Clear(packet, 0, packet.Length);
            // Nobody is left to take the answer once the client ended or closed its side: the service hears it, and the card can go.
            while (!answer.ready.WaitOne(500)) if (WaitForSingleObject(process, 0) != alive || !PeekNamedPipe(client.SafePipeHandle, IntPtr.Zero, 0, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero)) {
              Console.WriteLine("{\"id\":\"" + id + "\",\"gone\":true}"); throw new Refused();
            }
          } finally { lock (pending) pending.Remove(id); }
        }
        if (WaitForSingleObject(process, 0) != alive) throw new Refused();
        length = answer.data.Length;
        for (int i = 0; i < 4; i++) header[3 - i] = (byte)(length >> (8 * i));
        client.Write(header, 0, 4); client.Write(answer.data, 0, length);
      }
    }
  }

  static string Dispatch(string verb) {
    switch (verb) {
      case "hello-available": Request(); return "{\"available\":" + (Available() ? "true" : "false") + "}";
      case "hello-verify": { Dictionary<string, string> fields = Request("hwnd", "message"); return "{\"result\":" + Quote(Verify(Handle(fields["hwnd"]), Message(fields["message"]))) + "}"; }
      case "dpapi-protect": return Seal(Request("data")["data"], true);
      case "dpapi-unprotect": return Seal(Request("data")["data"], false);
      case "foreground-window": Request(); return "{\"hwnd\":" + Quote(Foreground()) + "}";
      case "clipboard-clear": ClearClipboard(Request("marker")["marker"]); return "{\"ok\":true}";
      case "clipboard-set": { Dictionary<string, string> fields = Request("data", "marker"); SetClipboard(fields["data"], fields["marker"]); return "{\"ok\":true}"; }
      case "protect-folder": ProtectFolder(Absolute(Request("path")["path"])); return "{\"ok\":true}";
      case "check-file": CheckFile(Absolute(Request("path")["path"])); return "{\"ok\":true}";
      case "user-path-add": return "{\"changed\":" + (ChangeUserPath(Absolute(Request("path")["path"]), true) ? "true" : "false") + "}";
      case "user-path-remove": return "{\"changed\":" + (ChangeUserPath(Absolute(Request("path")["path"]), false) ? "true" : "false") + "}";
      default: throw new Refused();
    }
  }

  // The console copies as the app does: the text kept out of clipboard history and the cloud, tagged with a marker that clipboard-clear compares.
  static void SetClipboard(string text, string marker) {
    Marker(marker);
    uint exclude = RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing"), history = RegisterClipboardFormat("CanIncludeInClipboardHistory"), cloud = RegisterClipboardFormat("CanUploadToCloudClipboard");
    if (exclude == 0 || history == 0 || cloud == 0 || text.Length == 0) throw new Refused();
    for (int attempt = 0; !OpenClipboard(IntPtr.Zero); attempt++) {
      if (attempt == 49) throw new Refused();
      Thread.Sleep(20);
    }
    try {
      if (!EmptyClipboard()) throw new Refused();
      Put(13, Encoding.Unicode.GetBytes(text + "\0"));
      Put(exclude, Encoding.ASCII.GetBytes(marker));
      Put(history, new byte[4]); Put(cloud, new byte[4]);
    } finally { CloseClipboard(); }
  }
  static void Put(uint format, byte[] data) {
    try {
      IntPtr memory = GlobalAlloc(0x0002, (UIntPtr)(uint)data.Length);
      if (memory == IntPtr.Zero) throw new Refused();
      IntPtr target = GlobalLock(memory);
      if (target == IntPtr.Zero) { GlobalFree(memory); throw new Refused(); }
      try { Marshal.Copy(data, 0, target, data.Length); } finally { GlobalUnlock(memory); }
      if (SetClipboardData(format, memory) == IntPtr.Zero) { GlobalFree(memory); throw new Refused(); }
    } finally { Array.Clear(data, 0, data.Length); }
  }
  static void Marker(string marker) {
    if (marker.Length != 32) throw new Refused();
    foreach (char c in marker) if (!((c >= (char)48 && c <= (char)57) || (c >= (char)97 && c <= (char)102))) throw new Refused();
  }

  // Compare and empty under one clipboard lock so a copy from another application stays intact.
  static void ClearClipboard(string marker) {
    if (marker.Length != 32) throw new Refused();
    foreach (char c in marker) if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) throw new Refused();
    uint format = RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing");
    if (format == 0) throw new Refused();
    for (int attempt = 0; !OpenClipboard(IntPtr.Zero); attempt++) {
      if (attempt == 49) throw new Refused();
      Thread.Sleep(20);
    }
    try {
      if (!IsClipboardFormatAvailable(format)) return;
      IntPtr memory = GetClipboardData(format);
      if (memory == IntPtr.Zero) throw new Refused();
      if (GlobalSize(memory).ToUInt64() < (ulong)marker.Length) return;
      IntPtr bytes = GlobalLock(memory);
      if (bytes == IntPtr.Zero) throw new Refused();
      try {
        for (int i = 0; i < marker.Length; i++) if (Marshal.ReadByte(bytes, i) != marker[i]) return;
      } finally { GlobalUnlock(memory); }
      if (!EmptyClipboard()) throw new Refused();
    } finally { CloseClipboard(); }
  }

  // Windows Hello.
  [MethodImpl(MethodImplOptions.NoInlining)]
  static bool Available() {
    return Wait(UserConsentVerifier.CheckAvailabilityAsync()) == UserConsentVerifierAvailability.Available;
  }

  // The compiler has no Windows.winmd to resolve AsTask, so the wait is a completion handler and an event.
  static T Wait<T>(Windows.Foundation.IAsyncOperation<T> operation) {
    using (ManualResetEvent done = new ManualResetEvent(false)) {
      operation.Completed = delegate(Windows.Foundation.IAsyncOperation<T> finished, Windows.Foundation.AsyncStatus status) { done.Set(); };
      done.WaitOne();
      return operation.GetResults();
    }
  }

  // The apartment stays initialized until the person answers, so the wait sits inside the try.
  [MethodImpl(MethodImplOptions.NoInlining)]
  static string Verify(long window, string text) {
    IntPtr name = IntPtr.Zero, message = IntPtr.Zero; object factory = null;
    int initialized = RoInitialize(0);
    if (initialized < 0 && initialized != unchecked((int)0x80010106)) Marshal.ThrowExceptionForHR(initialized);
    try {
      string type = "Windows.Security.Credentials.UI.UserConsentVerifier";
      WindowsCreateString(type, type.Length, out name); WindowsCreateString(text, text.Length, out message);
      Guid iid = typeof(IUserConsentVerifierInterop).GUID; RoGetActivationFactory(name, ref iid, out factory);
      Guid operationId = typeof(Windows.Foundation.IAsyncOperation<UserConsentVerificationResult>).GUID;
      object operation = ((IUserConsentVerifierInterop)factory).RequestVerificationForWindowAsync(new IntPtr(window), message, ref operationId);
      return Wait((Windows.Foundation.IAsyncOperation<UserConsentVerificationResult>)operation).ToString();
    } finally {
      if (factory != null) Marshal.ReleaseComObject(factory);
      if (message != IntPtr.Zero) WindowsDeleteString(message);
      if (name != IntPtr.Zero) WindowsDeleteString(name);
      if (initialized >= 0) RoUninitialize();
    }
  }

  // DPAPI, current user scope. Byte arrays are cleared once the answer is built.
  static string Seal(string text, bool protect) {
    if (text.Length == 0 || text.Length > 22000 || text.Length % 4 != 0) throw new Refused();
    foreach (char c in text) if (!(c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '+' || c == '/' || c == '=')) throw new Refused();
    byte[] input = null, result = null;
    try {
      try { input = Convert.FromBase64String(text); } catch (FormatException) { throw new Refused(); }
      if (input.Length == 0 || input.Length > 16384) throw new Refused();
      result = protect ? ProtectedData.Protect(input, null, DataProtectionScope.CurrentUser) : ProtectedData.Unprotect(input, null, DataProtectionScope.CurrentUser);
      return "{\"data\":\"" + Convert.ToBase64String(result) + "\"}";
    } finally {
      if (input != null) Array.Clear(input, 0, input.Length);
      if (result != null) Array.Clear(result, 0, result.Length);
    }
  }

  static string Foreground() {
    long window = GetForegroundWindow().ToInt64();
    if (window < 1) throw new InvalidOperationException();
    return window.ToString(CultureInfo.InvariantCulture);
  }

  // Fresh descriptor: only the owner and the access list, protected from inheritance, then read back and checked.
  static void ProtectFolder(string path) {
    DirectoryInfo folder = new DirectoryInfo(path);
    if (!folder.Exists || (folder.Attributes & FileAttributes.ReparsePoint) != 0) throw new Refused();
    using (WindowsIdentity identity = WindowsIdentity.GetCurrent()) {
      SecurityIdentifier user = identity.User;
      List<string> allowed = Allowed(user);
      DirectorySecurity acl = new DirectorySecurity(); acl.SetOwner(user); acl.SetAccessRuleProtection(true, false);
      foreach (string sid in allowed) acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid), FileSystemRights.FullControl, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
      folder.SetAccessControl(acl);
      DirectorySecurity actual = folder.GetAccessControl();
      if (!actual.AreAccessRulesProtected) throw new InvalidOperationException();
      Audit(actual, user, allowed);
    }
  }

  static void CheckFile(string path) {
    FileInfo file = new FileInfo(path);
    if (!file.Exists || (file.Attributes & FileAttributes.ReparsePoint) != 0) throw new Refused();
    using (WindowsIdentity identity = WindowsIdentity.GetCurrent()) Audit(file.GetAccessControl(), identity.User, Allowed(identity.User));
  }

  static List<string> Allowed(SecurityIdentifier user) { return new List<string>(new string[] { user.Value, SystemSid, AdministratorsSid }); }

  // The owner is the current user (or Administrators, below) and every rule, inherited ones too, allows only the user, SYSTEM or Administrators.
  static void Audit(CommonObjectSecurity security, SecurityIdentifier user, List<string> allowed) {
    // An elevated process gives the files it creates to the Administrators group, which the access list already allows in full; any other owner fails.
    IdentityReference owner = security.GetOwner(typeof(SecurityIdentifier));
    if (owner == null || !user.Equals(owner) && owner.Value != AdministratorsSid) throw new InvalidOperationException();
    foreach (AuthorizationRule rule in security.GetAccessRules(true, true, typeof(SecurityIdentifier))) {
      AccessRule access = (AccessRule)rule;
      if (access.AccessControlType != AccessControlType.Allow || !allowed.Contains(access.IdentityReference.Value)) throw new InvalidOperationException();
    }
  }

  // Reads the user Path without expanding it, keeps its kind, adds or removes the folder, then tells running programs so new terminals see it.
  // The answer is whether the Path changed: adding a folder already there, or removing one that is not, writes nothing.
  static bool ChangeUserPath(string folder, bool add) {
    if (folder.IndexOf(';') >= 0) throw new Refused();
    using (RegistryKey key = Registry.CurrentUser.OpenSubKey("Environment", true)) {
      if (key == null) throw new InvalidOperationException();
      bool has = false;
      foreach (string name in key.GetValueNames()) if (string.Equals(name, "Path", StringComparison.OrdinalIgnoreCase)) has = true;
      string current = has ? key.GetValue("Path", "", RegistryValueOptions.DoNotExpandEnvironmentNames) as string : "";
      RegistryValueKind kind = has ? key.GetValueKind("Path") : RegistryValueKind.ExpandString;
      if (current == null || kind != RegistryValueKind.String && kind != RegistryValueKind.ExpandString) throw new InvalidOperationException();
      List<string> parts = new List<string>();
      foreach (string part in current.Split(';')) if (part.Length > 0) parts.Add(part);
      if (!EditPath(parts, folder, add)) return false;
      key.SetValue("Path", string.Join(";", parts.ToArray()), kind);
    }
    UIntPtr ignored; SendMessageTimeout(new IntPtr(0xffff), 0x001A, UIntPtr.Zero, "Environment", 0x0002, 5000, out ignored);
    return true;
  }

  // The folder is matched without regard to case, as Windows matches paths. True when the list changed.
  static bool EditPath(List<string> parts, string folder, bool add) {
    bool found = parts.Exists(delegate(string part) { return string.Equals(part, folder, StringComparison.OrdinalIgnoreCase); });
    if (add) { if (found) return false; parts.Add(folder); return true; }
    return parts.RemoveAll(delegate(string part) { return string.Equals(part, folder, StringComparison.OrdinalIgnoreCase); }) > 0;
  }

  // Arguments.
  static long Handle(string text) {
    long window;
    if (text.Length == 0 || text.Length > 19 || text[0] == '0' || !long.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out window) || window < 1) throw new Refused();
    return window;
  }

  static string Message(string text) {
    if (text.Length == 0 || text.Length > 256) throw new Refused();
    foreach (char c in text) if (c < ' ' || c == '\u007f') throw new Refused();
    return text;
  }

  static string Absolute(string path) {
    if (path.Length < 3 || path.Length > 4096 || !(path[0] >= 'A' && path[0] <= 'Z' || path[0] >= 'a' && path[0] <= 'z') || path[1] != ':' || path[2] != '\\') throw new Refused();
    foreach (char c in path) if (c < ' ') throw new Refused();
    string full;
    try { full = Path.GetFullPath(path); } catch (Exception) { throw new Refused(); }
    if (!string.Equals(full, path, StringComparison.OrdinalIgnoreCase)) throw new Refused();
    return path;
  }

  // The request: one JSON line, at most 64 KiB, an object of string values whose keys are exactly the verb's.
  static Dictionary<string, string> Request(params string[] keys) {
    byte[] bytes = new byte[Cap + 1]; int count = 0;
    try {
      Stream input = Console.OpenStandardInput();
      for (;;) {
        int read = input.Read(bytes, count, bytes.Length - count);
        if (read <= 0) break;
        count += read;
        if (count > Cap) throw new Refused();
      }
      string text;
      try { text = new UTF8Encoding(false, true).GetString(bytes, 0, count); } catch (ArgumentException) { throw new Refused(); }
      if (text.EndsWith("\r\n", StringComparison.Ordinal)) text = text.Substring(0, text.Length - 2);
      else if (text.EndsWith("\n", StringComparison.Ordinal)) text = text.Substring(0, text.Length - 1);
      Dictionary<string, string> fields = Parse(text);
      if (fields.Count != keys.Length) throw new Refused();
      foreach (string key in keys) if (!fields.ContainsKey(key)) throw new Refused();
      return fields;
    } finally { Array.Clear(bytes, 0, bytes.Length); }
  }

  static Dictionary<string, string> Parse(string text) {
    Dictionary<string, string> fields = new Dictionary<string, string>(StringComparer.Ordinal); int i = 0;
    Space(text, ref i); Expect(text, ref i, '{'); Space(text, ref i);
    if (i < text.Length && text[i] == '}') i++;
    else for (;;) {
      string key = Str(text, ref i); Space(text, ref i); Expect(text, ref i, ':'); Space(text, ref i);
      string value = Str(text, ref i);
      if (fields.ContainsKey(key)) throw new Refused();
      fields.Add(key, value); Space(text, ref i);
      if (i < text.Length && text[i] == ',') { i++; Space(text, ref i); continue; }
      Expect(text, ref i, '}'); break;
    }
    Space(text, ref i);
    if (i != text.Length) throw new Refused();
    return fields;
  }

  static void Space(string text, ref int i) { while (i < text.Length && (text[i] == ' ' || text[i] == '\t')) i++; }

  static void Expect(string text, ref int i, char c) {
    if (i >= text.Length || text[i] != c) throw new Refused();
    i++;
  }

  static string Str(string text, ref int i) {
    Expect(text, ref i, '"');
    StringBuilder value = new StringBuilder();
    for (;;) {
      if (i >= text.Length) throw new Refused();
      char c = text[i++];
      if (c == '"') return value.ToString();
      if (c < ' ') throw new Refused();
      if (c != '\\') { value.Append(c); continue; }
      if (i >= text.Length) throw new Refused();
      c = text[i++];
      switch (c) {
        case '"': case '\\': case '/': value.Append(c); break;
        case 'b': value.Append('\b'); break;
        case 'f': value.Append('\f'); break;
        case 'n': value.Append('\n'); break;
        case 'r': value.Append('\r'); break;
        case 't': value.Append('\t'); break;
        case 'u':
          if (i + 4 > text.Length) throw new Refused();
          int code = 0;
          for (int k = 0; k < 4; k++) { int digit = "0123456789abcdef".IndexOf(char.ToLowerInvariant(text[i + k])); if (digit < 0) throw new Refused(); code = code * 16 + digit; }
          i += 4; value.Append((char)code); break;
        default: throw new Refused();
      }
    }
  }

  static string Quote(string value) {
    StringBuilder quoted = new StringBuilder("\"");
    foreach (char c in value) {
      if (c == '"' || c == '\\') quoted.Append('\\').Append(c);
      else if (c < ' ' || c > '~') quoted.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
      else quoted.Append(c);
    }
    return quoted.Append('"').ToString();
  }
}
