import { useContext } from "react";
import { ClientConfigContext } from "../state/config";

/**
 * Decorative top banner image configured via `site.banner`.
 *
 * Renders behind the page content (negative z-index, same pattern as the
 * compact header gradient) so the fixed header and content cards float over
 * it. Renders nothing when the config value is empty.
 */
export function TopBanner() {
  const config = useContext(ClientConfigContext);
  const banner = config.get<string>("site.banner");

  if (!banner) {
    return null;
  }

  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 -z-10 overflow-hidden">
      <div className="h-44 w-full sm:h-56 md:h-64 lg:h-72">
        <img src={banner} alt="" draggable={false} className="h-full w-full object-cover object-center" />
      </div>
      <div className="h-24 w-full bg-gradient-to-b from-transparent to-[rgb(var(--rin-canvas-rgb))]" />
    </div>
  );
}