"use client";
import { formatBytes, type OS } from "@remotemorrow/protocol";
import { apiLink, useQuery, type Installer } from "@/lib/api";
import { buttonClass, cx, OsIcon } from "./ui";

const NAMES: Record<OS, string> = { windows: "Windows", macos: "macOS", linux: "Linux" };
const KINDS: Record<string, string> = { exe: "64-bit EXE", dmg: "Apple Silicon DMG", appimage: "AppImage", deb: "DEB", rpm: "RPM" };
const COLORS: Record<OS, string> = { windows: "text-sky-400", macos: "text-slate-300", linux: "text-amber-200" };

/** Only offers installers that are really on the server, with their real sizes. */
export function DownloadCards() {
  const { data } = useQuery<{ installers: Installer[] }>("/downloads");
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      {(["windows", "macos", "linux"] as const).map((os) => {
        const files = data?.installers.filter((i) => i.os === os) ?? [];
        return (
          <div key={os} className="flex flex-col items-center rounded-lg border border-line bg-panel-2/40 p-4 pt-5">
            <OsIcon os={os} className={cx("size-9", COLORS[os])} /><h3 className="mt-2.5 mb-3 text-base font-semibold">{NAMES[os]}</h3>
            <div className="mt-auto w-full space-y-2">
              {files.map((f) => <a key={f.name} href={apiLink(f.url)} download className={cx(buttonClass("blue"), "w-full flex-col !gap-0")}>Download Client<small className="font-normal opacity-80">({KINDS[f.kind]}, {formatBytes(f.size)})</small></a>)}
              {data && !files.length && <p className="py-2.5 text-center text-dim">Not available yet</p>}
              {!data && <div className="h-12 animate-pulse rounded-md bg-panel-2" />}
            </div>
          </div>
        );
      })}
    </div>
  );
}
