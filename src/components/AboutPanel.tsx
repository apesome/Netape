import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { open } from "@tauri-apps/plugin-shell";
import { ABOUT_PROJECT as project, loadGithubAbout, type GithubAbout } from "../about";
import { checkAppUpdate, downloadAppUpdate, installAppUpdate, saveAutoDownloadUpdates, useAppUpdate, useAutoDownloadUpdates } from "../appUpdater";
import { useT } from "../i18n";
import { toast } from "./Toast";

function AboutIcon({ kind }: { kind: "source" | "issues" | "releases" }) {
  const paths = {
    source: <><path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-14-2 18"/></>,
    issues: <><path d="M21 11.5a8.5 8.5 0 0 1-12.6 7.4L3 21l2.1-5.4A8.5 8.5 0 1 1 21 11.5Z"/><path d="M8 10h8m-8 4h5"/></>,
    releases: <><path d="M12 3v12m-4-4 4 4 4-4M5 16v5h14v-5"/></>,
  };
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">{paths[kind]}</svg>;
}

export default function AboutPanel() {
  const t = useT();
  const [version, setVersion] = useState(project.version);
  const [github, setGithub] = useState<GithubAbout | null>(null);
  const update = useAppUpdate();
  const autoDownload = useAutoDownloadUpdates();
  const [savingAutoDownload, setSavingAutoDownload] = useState(false);
  useEffect(() => {
    let current = true;
    void getVersion().then(value => { if (current) setVersion(value); }).catch(() => {});
    return () => { current = false; };
  }, []);
  useEffect(() => {
    let current = true;
    void loadGithubAbout().then(value => { if (current) setGithub(value); });
    return () => { current = false; };
  }, []);
  const visit = (url: string) => { void open(url).catch(() => toast(t("about.linkFailed"), "error")); };
  const { phase } = update;
  const checkingAllowed = ["idle", "current", "error", "available"].includes(phase);
  const toggleAutoDownload = async (enabled: boolean) => {
    setSavingAutoDownload(true);
    try {
      await saveAutoDownloadUpdates(enabled);
    } catch {
      toast(t("about.updater.preferenceFailed"));
    } finally {
      setSavingAutoDownload(false);
    }
  };
  const updateStatus = phase === "checking" ? t("about.fetching")
    : phase === "current" ? t("about.upToDate")
    : phase === "available" ? t("about.updateAvailable", { version: update.version })
    : phase === "error" ? t(`about.updater.${update.operation}`)
    : t(`about.updater.${phase}`);
  return <section className="about-panel" aria-label={project.name}>
    <div className="about-brand"><img src="/icons/128x128.png" alt="" className="about-logo" draggable={false}/><div><h2 className="about-name">{project.name}</h2><span className="about-version">{t("about.version", { version })}</span></div></div>
    <p className="about-tagline">{t("about.tagline")}</p>
    <div className="about-features">{["terminal", "transfer", "ai"].map(item => <span key={item}>{t(`about.feature.${item}`)}</span>)}</div>
    <dl className="about-details">
      <div><dt>{t("about.author")}</dt><dd><button type="button" className="about-text-link" onClick={() => visit(project.authorUrl)}>{project.author}<span aria-hidden="true">↗</span></button></dd></div>
      <div><dt>{t("about.repository")}</dt><dd><button type="button" className="about-text-link" onClick={() => visit(project.url)}>{project.owner}/{project.repo}<span aria-hidden="true">↗</span></button></dd></div>
      <div className="about-update-row"><dt>{t("about.latestVersion")}</dt><dd>
        <span role="status">{updateStatus}{phase === "downloading" && update.percent !== undefined ? ` ${update.percent}%` : ""}</span>
        {phase === "downloading" && <progress className="about-update-progress" max={100} value={update.percent} aria-label={updateStatus}/>}
        {phase === "available" && <button type="button" className="about-update-button" onClick={() => void downloadAppUpdate()}>{t("about.downloadUpdate")}</button>}
        {phase === "ready" && <button type="button" className="about-update-button" onClick={() => void installAppUpdate()}>{t("about.updater.install")}</button>}
        {checkingAllowed && <button type="button" className="about-update-button" onClick={() => void checkAppUpdate()}>{t("about.checkUpdates")}</button>}
        {phase === "error" && <details className="about-update-error"><summary>{t("plugins.errorDetails")}</summary>{update.error}</details>}
      </dd></div>
      {phase !== "unsupported" && <div className="about-update-preference">
        <dt>
          <label htmlFor="about-auto-download">{t("about.updater.autoDownload")}</label>
          <p id="about-auto-download-hint">{t("about.updater.autoDownloadHint")}</p>
        </dt>
        <dd>
          <label className="sctl-switch">
            <input id="about-auto-download" type="checkbox" role="switch" aria-describedby="about-auto-download-hint"
              checked={autoDownload === true} disabled={autoDownload === undefined || savingAutoDownload}
              onChange={event => void toggleAutoDownload(event.currentTarget.checked)}/>
            <span className="sctl-switch-track"/>
          </label>
        </dd>
      </div>}
      <div><dt>{t("about.license")}</dt><dd>{project.license}</dd></div>
      {github?.stars != null && <div><dt>GitHub Stars</dt><dd>☆ {github.stars.toLocaleString()}</dd></div>}
    </dl>
    <div className="about-links">{(["source", "issues", "releases"] as const).map(kind => <button type="button" key={kind} onClick={() => visit(project.url + (kind === "source" ? "" : `/${kind}`))}><AboutIcon kind={kind}/>{t(`about.${kind}`)}<span aria-hidden="true">↗</span></button>)}</div>
  </section>;
}
