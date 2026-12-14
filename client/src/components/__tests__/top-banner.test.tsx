import "../../test/setup";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "bun:test";
import { CLIENT_CONFIG_DEFAULTS, ConfigWrapper } from "@rin/config";
import { ClientConfigContext, defaultClientConfig } from "../../state/config";
import { TopBanner } from "../top-banner";

afterEach(() => {
  cleanup();
});

function renderBanner(banner?: string) {
  const config = new ConfigWrapper(banner === undefined ? {} : { "site.banner": banner }, defaultClientConfig);

  return render(
    <ClientConfigContext.Provider value={config}>
      <TopBanner />
    </ClientConfigContext.Provider>,
  );
}

describe("site.banner config default", () => {
  it("defaults to an empty string", () => {
    expect(CLIENT_CONFIG_DEFAULTS.get("site.banner")).toBe("");
  });
});

describe("TopBanner", () => {
  it("renders nothing when no banner is configured", () => {
    const { container } = renderBanner();
    expect(container.innerHTML).toBe("");
  });

  it("renders nothing when the banner is an empty string", () => {
    const { container } = renderBanner("");
    expect(container.innerHTML).toBe("");
  });

  it("renders a decorative background image when a banner is configured", () => {
    const { container } = renderBanner("https://example.com/banner.png");
    const wrapper = container.firstElementChild as HTMLElement;

    expect(wrapper).not.toBeNull();
    expect(wrapper.getAttribute("aria-hidden")).toBe("true");
    expect(wrapper.className).toContain("pointer-events-none");
    expect(wrapper.className).toContain("-z-10");

    const img = wrapper.querySelector("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toBe("https://example.com/banner.png");
    expect(img?.getAttribute("alt")).toBe("");
  });

  it("falls back to the default config wrapper when rendered without a provider", () => {
    const { container } = render(<TopBanner />);
    expect(container.innerHTML).toBe("");
  });
});