using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Text;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public static class Explorer {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);

    public static int FrontWindow() {
        var window = IntPtr.Zero;
        const int DWMWA_CLOAKED = 14;
        while ((window = FindWindowEx(IntPtr.Zero, window, "CabinetWClass", null)) != IntPtr.Zero) {
            int cloaked;
            if (IsWindowVisible(window) && !IsIconic(window) &&
                DwmGetWindowAttribute(window, DWMWA_CLOAKED, out cloaked, sizeof(int)) == 0 && cloaked == 0)
                return window.ToInt32();
        }
        return 0;
    }

    // Windows 11 tabs share a top-level HWND. Each shell browser has its own child window.
    [ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IServiceProvider { IOleWindow QueryService(ref Guid service, ref Guid iid); }
    [ComImport, Guid("00000114-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IOleWindow { IntPtr GetWindow(); }

    public static bool ActiveTab(int window, object tab) {
        var shellBrowser = new Guid("000214E2-0000-0000-C000-000000000046");
        var iid = typeof(IOleWindow).GUID;
        var browser = ((IServiceProvider)tab).QueryService(ref shellBrowser, ref iid);
        // The active tab is first in z-order, even when inactive tabs report visibility.
        return browser.GetWindow() == FindWindowEx(new IntPtr(window), IntPtr.Zero, "ShellTabWindowClass", null);
    }

    // Use the built-in Shell automation interface without a separate interop assembly.
    static object Read(object target, string member, params object[] args) {
        return target.GetType().InvokeMember(member, BindingFlags.InvokeMethod | BindingFlags.GetProperty,
            null, target, args);
    }

    static IEnumerable<object> Items(object collection) {
        int count = Convert.ToInt32(Read(collection, "Count"));
        for (int i = 0; i < count; i++) yield return Read(collection, "Item", i);
    }

    public static IEnumerable<string> Selection(object windows, int front) {
        var tabs = new List<object>();
        foreach (object tab in Items(windows)) {
            if (Convert.ToInt64(Read(tab, "HWND")) == front) tabs.Add(tab);
        }
        if (tabs.Count > 1) tabs.RemoveAll(tab => !ActiveTab(front, tab));
        if (tabs.Count != 1) yield break;

        object selected = Read(Read(tabs[0], "Document"), "SelectedItems");
        foreach (object item in Items(selected)) {
            if ((bool)Read(item, "IsFileSystem") && !(bool)Read(item, "IsFolder"))
                yield return (string)Read(item, "Path");
        }
    }

    [STAThread]
    public static void Main(string[] args) {
        // The helper has no console. Write UTF-8 directly to the host's pipe.
        Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true });
        if (args.Length == 1 && args[0] == "--choose") {
            Application.EnableVisualStyles();
            using (var dialog = new OpenFileDialog { Title = "Choose Files", Multiselect = true }) {
                if (dialog.ShowDialog() == DialogResult.OK)
                    foreach (string path in dialog.FileNames) Console.WriteLine(path);
            }
            return;
        }
        int front = FrontWindow();
        if (front == 0) return;
        object shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
        foreach (string path in Selection(Read(shell, "Windows"), front)) Console.WriteLine(path);
    }
}
