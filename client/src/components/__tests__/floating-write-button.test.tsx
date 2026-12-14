import "../../test/setup";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, mock } from "bun:test";
import { ProfileContext } from "../../state/profile";
import { FloatingWriteButton } from "../floating-write-button";

mock.module("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

mock.module("wouter", () => ({
  useLocation: () => ["/", mock()],
}));

afterEach(() => {
  cleanup();
});

function renderWithProfile(profile: { id: number; avatar: string; permission: boolean; name: string } | null) {
  return render(
    <ProfileContext.Provider value={profile}>
      <FloatingWriteButton />
    </ProfileContext.Provider>,
  );
}

describe("FloatingWriteButton", () => {
  it("renders nothing for visitors", () => {
    const { container } = renderWithProfile(null);

    expect(container.childElementCount).toBe(0);
  });

  it("renders nothing for signed-in non-admin users", () => {
    const { container } = renderWithProfile({
      id: 1,
      avatar: "",
      permission: false,
      name: "member",
    });

    expect(container.childElementCount).toBe(0);
  });

  it("renders the quick write button for admins", () => {
    const { getByRole } = renderWithProfile({
      id: 1,
      avatar: "",
      permission: true,
      name: "admin",
    });

    expect(getByRole("button", { name: "write_new" }).isConnected).toBe(true);
  });
});
