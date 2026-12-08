import { CONTACT_EMAIL } from "@/lib/contact";
import { pageTitle } from "@/lib/i18n/page-title";
import { getTranslations } from "@/lib/i18n/server";
import { BACKUP_RETENTION_DAYS, DRAFT_RETENTION_DAYS, PUBLISHED_RETENTION_DAYS } from "@/lib/media/rules";

// The one place that says what is kept and for how long. The retention numbers come from the same
// constants the timers and the upload page use.
export default async function PrivacyPage() {
  const t = await getTranslations();
  const sections = [
    ["privacyKeepHeading", "privacyKeepBody"],
    ["privacyDeviceHeading", "privacyDeviceBody"],
    ["privacyServicesHeading", "privacyServicesBody"],
    ["privacyDraftsHeading", "privacyDraftsBody"],
    ["privacyPublishedHeading", "privacyPublishedBody"],
    ["privacyRemovalHeading", "privacyRemovalBody"],
    ["privacyBackupsHeading", "privacyBackupsBody"],
    ["privacyContactHeading", "privacyContactBody"],
  ] as const;
  return (
    <section className="panel account-sheet stack" aria-labelledby="privacy-heading">
      <div className="workspace-heading">
        <h1 id="privacy-heading">{t("privacy")}</h1>
        <p className="muted">{t("privacyHelp")}</p>
      </div>
      {sections.map(([heading, body]) => (
        <div key={heading}>
          <h2>{t(heading)}</h2>
          <p>{t(body, { days: DRAFT_RETENTION_DAYS, publishedDays: PUBLISHED_RETENTION_DAYS, backupDays: BACKUP_RETENTION_DAYS, email: CONTACT_EMAIL })}</p>
          {heading === "privacyServicesHeading" && (
            <>
              <p>{t("privacyGoogleSignIn")}</p>
              <p>
                <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">{t("privacyGoogleLink")}</a>
              </p>
            </>
          )}
          {heading === "privacyContactHeading" && (
            <p>
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
            </p>
          )}
        </div>
      ))}
    </section>
  );
}

export const generateMetadata = () => pageTitle("titlePrivacy");
