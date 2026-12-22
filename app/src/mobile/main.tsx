import ReactDOM from "react-dom/client";
import { Component, type ReactNode } from "react";
import { LangProvider } from "../lib/i18n";
import { useMobileService } from "../lib/serviceTransport";
import { createNativeMobileAdapters } from "./native";
import { createMobileRuntime } from "./runtime";
import { MobileApp } from "./MobileApp";
import { applyTheme } from "../lib/theme";
import { readMobilePreferences, mobileLanguageStorage } from "./preferences";
import "../styles/theme.css";
import "../styles/Mobile.css";

const native = createNativeMobileAdapters();
const runtime = createMobileRuntime(native);
const appearance = readMobilePreferences();
applyTheme(appearance.theme, appearance.palette, appearance.amoled, false);
useMobileService(runtime.call);
class MobileBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <main className="mobile-card">
        <h1>Photos for Proton</h1>
        <p>The app could not open this screen.</p>
        <button onClick={() => location.reload()}>Reopen</button>
      </main>
    ) : (
      this.props.children
    );
  }
}
ReactDOM.createRoot(document.getElementById("root")!, {
  onCaughtError() {},
  onUncaughtError() {},
}).render(
  <MobileBoundary>
    <LangProvider storage={mobileLanguageStorage}>
      <MobileApp runtime={runtime} native={native} />
    </LangProvider>
  </MobileBoundary>,
);
