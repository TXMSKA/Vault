// Vault's passkey provider for Windows 11: the program Windows starts when a site or an app asks for a passkey and the person picks Vault.
// It holds no key and decides nothing. It checks that the request comes from Windows, hands the CTAP2 request to Vault through
// `vault passkey-bridge` (one JSON line each way), and gives Windows the answer Vault signed after the person approved it in Vault's own card.
// Verbs: -PluginActivated (started by Windows through COM), register, state, sync. It runs only inside Vault's package (package identity).
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

[assembly: AssemblyTitle("Vault passkeys")]
[assembly: AssemblyProduct("Vault")]
[assembly: AssemblyVersion("0.0.0.0")]
[assembly: AssemblyFileVersion("0.0.0.0")]

namespace VaultPasskeys {
  [ComVisible(true), Guid("d26bcf6f-b54c-43ff-9f06-d5bf148625f7"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPluginAuthenticator {
    [PreserveSig] int MakeCredential(IntPtr request, IntPtr response);
    [PreserveSig] int GetAssertion(IntPtr request, IntPtr response);
    [PreserveSig] int CancelOperation(IntPtr request);
    [PreserveSig] int GetLockStatus(out int status);
  }

  static class Native {
    public const string Clsid = "e76bda25-ad9e-4b70-8921-070efa933ea1";
    public static readonly Guid Class = new Guid(Clsid);
    public const int S_OK = 0, E_FAIL = unchecked((int)0x80004005), E_INVALIDARG = unchecked((int)0x80070057), E_ACCESSDENIED = unchecked((int)0x80070005);
    public const int NTE_USER_CANCELLED = unchecked((int)0x80090036), NTE_NOT_FOUND = unchecked((int)0x80090011), NTE_EXISTS = unchecked((int)0x8009000F), NTE_NOT_SUPPORTED = unchecked((int)0x80090029);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct AddOptions {
      public IntPtr pwszAuthenticatorName; public IntPtr rclsid; public IntPtr pwszPluginRpId; public IntPtr pwszLightThemeLogoSvg; public IntPtr pwszDarkThemeLogoSvg;
      public uint cbAuthenticatorInfo; public IntPtr pbAuthenticatorInfo; public uint cSupportedRpIds; public IntPtr ppwszSupportedRpIds;
    }
    [StructLayout(LayoutKind.Sequential)] public struct CredentialDetails {
      public uint cbCredentialId; public IntPtr pbCredentialId; public IntPtr pwszRpId; public IntPtr pwszRpName; public uint cbUserId; public IntPtr pbUserId; public IntPtr pwszUserName; public IntPtr pwszUserDisplayName;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct PssPadding { public string pszAlgId; public uint cbSalt; }
    [DllImport("webauthn.dll")] public static extern int WebAuthNPluginAddAuthenticator(ref AddOptions options, out IntPtr response);
    [DllImport("webauthn.dll")] public static extern void WebAuthNPluginFreeAddAuthenticatorResponse(IntPtr response);
    [DllImport("webauthn.dll")] public static extern int WebAuthNPluginGetAuthenticatorState(ref Guid clsid, out int state);
    [DllImport("webauthn.dll")] public static extern int WebAuthNPluginAuthenticatorAddCredentials(ref Guid clsid, uint count, [In] CredentialDetails[] details);
    [DllImport("webauthn.dll")] public static extern int WebAuthNPluginAuthenticatorRemoveAllCredentials(ref Guid clsid);
    [DllImport("webauthn.dll")] public static extern int WebAuthNPluginGetOperationSigningPublicKey(ref Guid clsid, out uint cb, out IntPtr pb);
    [DllImport("webauthn.dll")] public static extern void WebAuthNPluginFreePublicKeyResponse(IntPtr pb);
    [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)] public static extern int NCryptOpenStorageProvider(out IntPtr provider, string name, uint flags);
    [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)] public static extern int NCryptImportKey(IntPtr provider, IntPtr importKey, string blobType, IntPtr parameters, out IntPtr key, byte[] blob, uint cb, uint flags);
    [DllImport("ncrypt.dll")] public static extern int NCryptVerifySignature(IntPtr key, ref PssPadding padding, byte[] hash, uint cbHash, byte[] signature, uint cbSignature, uint flags);
    [DllImport("ncrypt.dll", EntryPoint = "NCryptVerifySignature")] public static extern int NCryptVerifySignatureNoPadding(IntPtr key, IntPtr padding, byte[] hash, uint cbHash, byte[] signature, uint cbSignature, uint flags);
    [DllImport("ncrypt.dll")] public static extern int NCryptFreeObject(IntPtr handle);
    [DllImport("ole32.dll")] public static extern IntPtr CoTaskMemAlloc(UIntPtr size);
    [DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int processId);
  }

  /// <summary>The answer to one request, or the HRESULT Windows gets instead.</summary>
  sealed class Outcome { public int Result; public byte[] Response; }

  [ComVisible(true), Guid(Native.Clsid), ClassInterface(ClassInterfaceType.None)]
  public sealed class Authenticator : IPluginAuthenticator {
    // The bridge of each request Windows has not finished, by its transaction id, so CancelOperation can reach it.
    static readonly Dictionary<Guid, Process> running = new Dictionary<Guid, Process>();
    public int MakeCredential(IntPtr request, IntPtr response) { return Operation("create", request, response); }
    public int GetAssertion(IntPtr request, IntPtr response) { return Operation("get", request, response); }
    public int CancelOperation(IntPtr request) {
      if (request == IntPtr.Zero) return Native.E_INVALIDARG;
      Guid transaction = (Guid)Marshal.PtrToStructure(request, typeof(Guid));
      Process bridge; lock (running) running.TryGetValue(transaction, out bridge);
      if (bridge == null) return Native.NTE_NOT_FOUND;
      try { bridge.StandardInput.WriteLine("cancel"); bridge.StandardInput.Flush(); } catch (Exception) { }
      return Native.S_OK;
    }
    public int GetLockStatus(out int status) {
      status = 0; // PluginLocked
      Dictionary<string, object> answer = Program.Bridge("{\"op\":\"status\"}", Guid.Empty);
      if (answer != null && answer.ContainsKey("locked") && false.Equals(answer["locked"])) status = 1; // PluginUnlocked
      return Native.S_OK;
    }
    int Operation(string op, IntPtr request, IntPtr response) {
      Program.Touch();
      try {
        if (request == IntPtr.Zero || response == IntPtr.Zero) return Native.E_INVALIDARG;
        // WEBAUTHN_PLUGIN_OPERATION_REQUEST on x64: hWnd 0, transactionId 8, cbRequestSignature 24, pbRequestSignature 32, requestType 40, cbEncodedRequest 44, pbEncodedRequest 48.
        Guid transaction = (Guid)Marshal.PtrToStructure(request + 8, typeof(Guid));
        byte[] signature = Program.Read(Marshal.ReadIntPtr(request, 32), (uint)Marshal.ReadInt32(request, 24));
        int type = Marshal.ReadInt32(request, 40);
        byte[] encoded = Program.Read(Marshal.ReadIntPtr(request, 48), (uint)Marshal.ReadInt32(request, 44));
        if (type != 1 || encoded.Length == 0 || encoded.Length > 12000) return Native.E_INVALIDARG;
        // Only Windows signs requests with the key it gave Vault's provider; anything else is refused.
        if (!Program.FromWindows(encoded, signature)) return Native.E_ACCESSDENIED;
        // Vault's card has to come to the front: the right Windows gave this request is passed on.
        Native.AllowSetForegroundWindow(-1);
        Outcome outcome = Program.Ask(op, encoded, transaction);
        if (outcome.Result != Native.S_OK) return outcome.Result;
        IntPtr buffer = Native.CoTaskMemAlloc(new UIntPtr((uint)outcome.Response.Length));
        if (buffer == IntPtr.Zero) return Native.E_FAIL;
        Marshal.Copy(outcome.Response, 0, buffer, outcome.Response.Length);
        // WEBAUTHN_PLUGIN_OPERATION_RESPONSE on x64: cbEncodedResponse 0, pbEncodedResponse 8.
        Marshal.WriteInt32(response, 0, outcome.Response.Length); Marshal.WriteIntPtr(response, 8, buffer);
        if (op == "create") ThreadPool.QueueUserWorkItem(_ => Program.Sync());
        return Native.S_OK;
      } catch (Exception) { return Native.E_FAIL; }
      finally { Program.Touch(); }
    }
    internal static void Track(Guid transaction, Process bridge) { if (transaction == Guid.Empty) return; lock (running) { if (bridge == null) running.Remove(transaction); else running[transaction] = bridge; } }
  }

  static class Program {
    const int IdleMs = 120000;
    static long last = Environment.TickCount;
    static int busy;
    internal static void Touch() { Interlocked.Exchange(ref last, Environment.TickCount); }
    internal static byte[] Read(IntPtr pointer, uint length) { byte[] bytes = new byte[length]; if (length > 0 && pointer != IntPtr.Zero) Marshal.Copy(pointer, bytes, 0, (int)length); return bytes; }

    [MTAThread]
    static int Main(string[] args) {
      string verb = args.Length == 1 ? args[0] : "";
      if (verb == "-PluginActivated") return Serve();
      if (verb == "register") return Register();
      if (verb == "state") { int state; Guid id = Native.Class; int result = Native.WebAuthNPluginGetAuthenticatorState(ref id, out state); Console.WriteLine(result != 0 ? "unavailable" : state == 1 ? "enabled" : "disabled"); return 0; }
      if (verb == "sync") return Sync() ? 0 : 1;
      return 2;
    }

    // Windows started this program to serve its requests: the class is offered to it until no request came for two minutes.
    static int Serve() {
      var services = new RegistrationServices();
      int cookie = services.RegisterTypeForComClients(typeof(Authenticator), RegistrationClassContext.LocalServer, RegistrationConnectionType.MultipleUse);
      try { while (Environment.TickCount - Interlocked.Read(ref last) < IdleMs || Volatile.Read(ref busy) > 0) Thread.Sleep(1000); }
      finally { services.UnregisterTypeForComClients(cookie); }
      return 0;
    }

    // Tells Windows that Vault is a passkey provider. The person turns it on in Settings, Accounts, Passkeys, Advanced options.
    static int Register() {
      byte[] info = GetInfo();
      string logo = Convert.ToBase64String(Encoding.UTF8.GetBytes("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" rx=\"22\" fill=\"#232a33\"/><path transform=\"translate(19 19) scale(0.62)\" d=\"M50 16 A20 20 0 0 1 60 53.32 L65 84 H35 L40 53.32 A20 20 0 0 1 50 16 Z\" fill=\"#d6b46e\"/></svg>"));
      IntPtr name = Marshal.StringToHGlobalUni("Vault"), rp = Marshal.StringToHGlobalUni("txmska.com"), svg = Marshal.StringToHGlobalUni(logo), pinfo = Marshal.AllocHGlobal(info.Length), pclsid = Marshal.AllocHGlobal(16);
      try {
        Marshal.Copy(info, 0, pinfo, info.Length); Marshal.StructureToPtr(Native.Class, pclsid, false);
        var options = new Native.AddOptions { pwszAuthenticatorName = name, rclsid = pclsid, pwszPluginRpId = rp, pwszLightThemeLogoSvg = svg, pwszDarkThemeLogoSvg = svg, cbAuthenticatorInfo = (uint)info.Length, pbAuthenticatorInfo = pinfo };
        IntPtr answer; int result = Native.WebAuthNPluginAddAuthenticator(ref options, out answer);
        if (answer != IntPtr.Zero) Native.WebAuthNPluginFreeAddAuthenticatorResponse(answer);
        // Already registered is registered.
        Console.WriteLine(result == 0 || result == Native.NTE_EXISTS ? "registered" : "failed 0x" + result.ToString("x8"));
        return result == 0 || result == Native.NTE_EXISTS ? 0 : 1;
      } finally { Marshal.FreeHGlobal(name); Marshal.FreeHGlobal(rp); Marshal.FreeHGlobal(svg); Marshal.FreeHGlobal(pinfo); Marshal.FreeHGlobal(pclsid); }
    }
    // authenticatorGetInfo: versions FIDO_2_0 and FIDO_2_1, Vault's AAGUID, options rk, up and uv, transport internal, algorithm ES256.
    static byte[] GetInfo() {
      return Hex("a5" + "0182" + "684649444f5f325f30" + "684649444f5f325f31" + "0350" + "5ba0e8d4c2a34f0e9b7a1c6e3d2f8a41"
        + "04a3" + "62726bf5" + "627570f5" + "627576f5" + "0981" + "68696e7465726e616c" + "0a81" + "a2" + "63616c6726" + "6474797065" + "6a7075626c69632d6b6579");
    }
    static byte[] Hex(string text) { byte[] bytes = new byte[text.Length / 2]; for (int i = 0; i < bytes.Length; i++) bytes[i] = Convert.ToByte(text.Substring(i * 2, 2), 16); return bytes; }

    // The request carries Windows' signature over its bytes, made with the key Windows keeps for Vault's provider (RSA-PSS or ECDSA, SHA-256).
    internal static bool FromWindows(byte[] encoded, byte[] signature) {
      if (signature.Length == 0) return false;
      uint cb; IntPtr pb; Guid id = Native.Class;
      if (Native.WebAuthNPluginGetOperationSigningPublicKey(ref id, out cb, out pb) != 0 || pb == IntPtr.Zero) return false;
      byte[] blob = Read(pb, cb); Native.WebAuthNPluginFreePublicKeyResponse(pb);
      IntPtr provider = IntPtr.Zero, key = IntPtr.Zero;
      try {
        if (Native.NCryptOpenStorageProvider(out provider, "Microsoft Software Key Storage Provider", 0) != 0) return false;
        if (Native.NCryptImportKey(provider, IntPtr.Zero, "PUBLICBLOB", IntPtr.Zero, out key, blob, (uint)blob.Length, 0) != 0) return false;
        byte[] hash; using (var sha = SHA256.Create()) hash = sha.ComputeHash(encoded);
        bool rsa = blob.Length >= 4 && BitConverter.ToUInt32(blob, 0) == 0x31415352;
        if (rsa) { var padding = new Native.PssPadding { pszAlgId = "SHA256", cbSalt = 32 }; return Native.NCryptVerifySignature(key, ref padding, hash, (uint)hash.Length, signature, (uint)signature.Length, 8) == 0; }
        return Native.NCryptVerifySignatureNoPadding(key, IntPtr.Zero, hash, (uint)hash.Length, signature, (uint)signature.Length, 0) == 0;
      } finally { if (key != IntPtr.Zero) Native.NCryptFreeObject(key); if (provider != IntPtr.Zero) Native.NCryptFreeObject(provider); }
    }

    internal static Outcome Ask(string op, byte[] encoded, Guid transaction) {
      Interlocked.Increment(ref busy);
      try {
        Dictionary<string, object> answer = Bridge("{\"op\":\"" + op + "\",\"request\":\"" + Convert.ToBase64String(encoded) + "\"}", transaction);
        if (answer == null) return new Outcome { Result = Native.E_FAIL };
        object state, error, response; answer.TryGetValue("state", out state); answer.TryGetValue("error", out error); answer.TryGetValue("response", out response);
        if ("done".Equals(state) && response is string) return new Outcome { Result = Native.S_OK, Response = Convert.FromBase64String((string)response) };
        if ("excluded".Equals(state)) return new Outcome { Result = Native.NTE_EXISTS };
        if ("unsupported".Equals(error)) return new Outcome { Result = Native.NTE_NOT_SUPPORTED };
        if ("invalid".Equals(error)) return new Outcome { Result = Native.E_INVALIDARG };
        return new Outcome { Result = error != null ? Native.E_FAIL : Native.NTE_USER_CANCELLED };
      } finally { Interlocked.Decrement(ref busy); Touch(); }
    }

    // Vault's console beside this program: <Vault>\node.exe and <Vault>\lib\cli\src\main.js, this program being <Vault>\lib\helper\bin\vault-passkey.exe.
    internal static Dictionary<string, object> Bridge(string line, Guid transaction) {
      string here = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), root = Path.GetFullPath(Path.Combine(here, "..", "..", ".."));
      string node = Path.Combine(root, "node.exe"), cli = Path.Combine(root, "lib", "cli", "src", "main.js");
      if (!File.Exists(node) || !File.Exists(cli)) return null;
      var start = new ProcessStartInfo(node, "\"" + cli + "\" passkey-bridge") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8 };
      using (Process bridge = Process.Start(start)) {
        Authenticator.Track(transaction, bridge);
        try {
          bridge.StandardInput.WriteLine(line); bridge.StandardInput.Flush();
          bridge.ErrorDataReceived += (sender, e) => { }; bridge.BeginErrorReadLine();
          string answer = bridge.StandardOutput.ReadLine();
          try { bridge.StandardInput.Close(); } catch (Exception) { }
          if (!bridge.WaitForExit(5000)) try { bridge.Kill(); } catch (Exception) { }
          if (string.IsNullOrEmpty(answer)) return null;
          return new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 }.Deserialize<Dictionary<string, object>>(answer);
        } catch (Exception) { return null; }
        finally { Authenticator.Track(transaction, null); }
      }
    }

    // Windows lists the passkeys of the providers it knows: the list is replaced with the passkeys Vault holds, without any key.
    internal static bool Sync() {
      Dictionary<string, object> answer = Bridge("{\"op\":\"cache\"}", Guid.Empty);
      object list; if (answer == null || !answer.TryGetValue("credentials", out list) || !(list is ArrayList)) return false;
      var held = new List<IntPtr>(); var details = new List<Native.CredentialDetails>();
      Func<byte[], IntPtr> bytes = value => { IntPtr p = Marshal.AllocHGlobal(Math.Max(1, value.Length)); Marshal.Copy(value, 0, p, value.Length); held.Add(p); return p; };
      Func<object, IntPtr> text = value => { IntPtr p = Marshal.StringToHGlobalUni(value as string ?? ""); held.Add(p); return p; };
      try {
        foreach (object item in (ArrayList)list) {
          var row = item as Dictionary<string, object>; if (row == null) continue;
          byte[] id = FromB64u(row["id"] as string), user = FromB64u(row["userId"] as string); if (id == null || user == null) continue;
          details.Add(new Native.CredentialDetails { cbCredentialId = (uint)id.Length, pbCredentialId = bytes(id), pwszRpId = text(row["rpId"]), pwszRpName = text(row["rpName"]), cbUserId = (uint)user.Length, pbUserId = bytes(user), pwszUserName = text(row["userName"]), pwszUserDisplayName = text(row["displayName"]) });
        }
        Guid id2 = Native.Class; Native.WebAuthNPluginAuthenticatorRemoveAllCredentials(ref id2);
        return details.Count == 0 || Native.WebAuthNPluginAuthenticatorAddCredentials(ref id2, (uint)details.Count, details.ToArray()) == 0;
      } finally { foreach (IntPtr p in held) Marshal.FreeHGlobal(p); }
    }
    static byte[] FromB64u(string text) {
      if (string.IsNullOrEmpty(text)) return null;
      string padded = text.Replace('-', '+').Replace('_', '/'); padded += new string('=', (4 - padded.Length % 4) % 4);
      try { return Convert.FromBase64String(padded); } catch (FormatException) { return null; }
    }
  }
}
