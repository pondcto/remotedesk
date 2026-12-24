"use client";
import { PageTitle } from "@/components/shell";
import { Card, Select, Toggle } from "@/components/ui";
import { usePrefs, type Prefs } from "@/lib/prefs";

export default function Page() {
  const [prefs, setPrefs] = usePrefs();
  return (
    <><PageTitle>General</PageTitle>
      <Card title="New sessions in this browser" className="max-w-2xl">
        <div className="divide-y divide-line px-5 pb-2 *:flex *:items-center *:justify-between *:gap-6 *:py-4">
          <label><span><b className="font-semibold">Picture quality</b><span className="block text-dim">Sharp suits text. Smooth suits video and slow connections.</span></span>
            <Select value={prefs.quality} onChange={(e) => setPrefs({ quality: e.target.value as Prefs["quality"] })}><option value="auto">Automatic</option><option value="sharp">Sharp</option><option value="smooth">Smooth</option></Select></label>
          <label><span><b className="font-semibold">Screen size</b><span className="block text-dim">Fit the remote screen to the window, or show it pixel for pixel.</span></span>
            <Select value={prefs.scale} onChange={(e) => setPrefs({ scale: e.target.value as Prefs["scale"] })}><option value="fit">Fit to window</option><option value="actual">Actual size</option></Select></label>
          <div><span><b className="font-semibold">Send system shortcuts in full screen</b><span className="block text-dim">Alt+Tab, Esc and the Windows key go to the remote computer. Chrome and Edge only.</span></span><Toggle label="Send system shortcuts in full screen" on={prefs.lockKeyboard} onChange={(lockKeyboard) => setPrefs({ lockKeyboard })} /></div>
        </div>
      </Card></>
  );
}
