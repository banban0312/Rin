import "../../../../test/setup";
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, mock } from "bun:test";
import { ConfigWrapper } from "../../../../state/config";
import { ClientConfigContext, defaultClientConfig } from "../../../../state/config";
import type { Profile } from "../../../../state/profile";
import { HeaderActions, UserAvatar } from "../action-buttons";

mock.module("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

mock.module("wouter", () => ({
  useLocation: () => ["/", mock()],
}));

mock.module("reactjs-popup", () => ({
  default: ({ trigger }: { trigger: React.ReactNode }) => <>{trigger}</>,
}));

mock.module("react-modal", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

mock.module("../../../../app/runtime", () => ({
  client: {
    user: {
      logout: mock(),
    },
  },
}));

mock.module("../../../../utils/auth", () => ({
  removeAuthToken: mock(),
}));

afterEach(() => {
  cleanup();
});

function renderUserAvatar({
  loginEnabled,
  profile,
}: {
  loginEnabled: boolean;
  profile?: Profile | null;
}) {
  const config = new ConfigWrapper({ "login.enabled": loginEnabled }, defaultClientConfig);

  return render(
    <ClientConfigContext.Provider value={config}>
      <UserAvatar profile={profile} />
    </ClientConfigContext.Provider>,
  );
}

describe("UserAvatar", () => {
  it("hides the login entry when login is disabled and the user is signed out", () => {
    const { container } = renderUserAvatar({ loginEnabled: false, profile: null });

    expect(container.childElementCount).toBe(0);
  });

  it("shows the avatar menu when login is disabled but the user is signed in", () => {
    const { container } = renderUserAvatar({
      loginEnabled: false,
      profile: {
        id: 1,
        avatar: "",
        permission: true,
        name: "admin",
      },
    });

    expect(within(container).getByRole("button", { name: "profile.title" }).isConnected).toBe(true);
  });
});

function renderHeaderActions(profile: Profile | null) {
  const config = new ConfigWrapper({ "login.enabled": true }, defaultClientConfig);

  return render(
    <ClientConfigContext.Provider value={config}>
      <HeaderActions profile={profile} />
    </ClientConfigContext.Provider>,
  );
}

describe("HeaderActions", () => {
  it("shows the write button for admins", () => {
    const { container } = renderHeaderActions({
      id: 1,
      avatar: "",
      permission: true,
      name: "admin",
    });

    expect(within(container).getByRole("button", { name: "writing" }).isConnected).toBe(true);
  });

  it("hides the write button for visitors", () => {
    const { container } = renderHeaderActions(null);

    expect(within(container).queryByRole("button", { name: "writing" })).toBeNull();
  });

  it("hides the write button for signed-in non-admin users", () => {
    const { container } = renderHeaderActions({
      id: 1,
      avatar: "",
      permission: false,
      name: "member",
    });

    expect(within(container).queryByRole("button", { name: "writing" })).toBeNull();
  });
});
