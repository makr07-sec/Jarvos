import { useEffect, useState } from "react";
import Orb from "./screens/Orb";
import Settings from "./screens/Settings";
import { getWindowLabel } from "./platform/platform";

// Two surfaces only (spec §6): the orb overlay (window "main") and a
// conventional Settings window ("settings"). In the browser preview the
// settings surface lives at #/settings.
export default function App() {
  const [label, setLabel] = useState<string | null>(null);

  useEffect(() => {
    void getWindowLabel().then(setLabel);
  }, []);

  if (label === null) return null;
  return label === "settings" ? <Settings /> : <Orb />;
}
