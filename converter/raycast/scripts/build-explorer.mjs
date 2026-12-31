import { execFileSync } from "node:child_process";
import { join } from "node:path";

if (process.platform === "win32") {
  const compiler = join(process.env.SystemRoot, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe");
  execFileSync(
    compiler,
    [
      "/nologo",
      "/optimize+",
      "/target:winexe",
      "/platform:anycpu",
      "/reference:System.Windows.Forms.dll",
      `/out:${join("assets", "explorer-selection.exe")}`,
      join("assets", "explorer-selection.cs"),
    ],
    {
      stdio: "inherit",
      windowsHide: true,
    },
  );
}
