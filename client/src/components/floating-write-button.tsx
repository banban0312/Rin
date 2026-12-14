import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "wouter";
import { ProfileContext } from "../state/profile";

/**
 * Floating quick-write button pinned to the bottom-right corner.
 * Only visible to signed-in administrators, and only mounted inside the
 * public AppRoute shell, so admin pages never show it.
 */
export function FloatingWriteButton() {
  const profile = useContext(ProfileContext);
  const { t } = useTranslation();
  const [, setLocation] = useLocation();

  if (!profile?.permission) {
    return null;
  }

  return (
    <button
      type="button"
      onClick={() => setLocation("/admin/writing")}
      title={t("write_new")}
      aria-label={t("write_new")}
      className="fixed bottom-6 right-6 z-30 flex h-14 w-14 items-center justify-center rounded-full bg-theme text-white shadow-lg shadow-theme/30 transition-transform duration-200 hover:scale-105 active:scale-95"
    >
      <i className="ri-add-line text-2xl" aria-hidden="true" />
    </button>
  );
}
