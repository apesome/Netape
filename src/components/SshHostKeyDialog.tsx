import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useT } from "../i18n";

interface HostKeyRequest {
  reqId: string;
  host: string;
  port: number;
  fingerprint: string;
  previousFingerprint: string | null;
}

export default function SshHostKeyDialog() {
  const t = useT();
  const [queue, setQueue] = useState<HostKeyRequest[]>([]);
  const request = queue[0];

  useEffect(() => {
    let active = true;
    const subscriptions = [
      listen<HostKeyRequest>("ssh://host-key-request", ({ payload }) => {
        if (active) setQueue(current => [...current, payload]);
      }),
      listen<string>("ssh://host-key-closed", ({ payload }) => {
        if (active) setQueue(current => current.filter(item => item.reqId !== payload));
      }),
    ];
    return () => {
      active = false;
      subscriptions.forEach(subscription => void subscription.then(unlisten => unlisten(), () => {}));
    };
  }, []);

  if (!request) return null;
  const answer = (approved: boolean) => {
    setQueue(current => current.filter(item => item.reqId !== request.reqId));
    void invoke("ssh_host_key_respond", { reqId: request.reqId, approved }).catch(console.error);
  };

  return (
    <div className="dialog-overlay">
      <div key={request.reqId} className="dialog dialog-kbi" role="alertdialog" aria-modal="true"
        aria-labelledby="ssh-host-key-title" onKeyDown={event => {
          if (event.key === "Escape") {
            event.stopPropagation();
            answer(false);
          }
        }}>
        <div className="dialog-header">
          <h2 className="dialog-title" id="ssh-host-key-title">
            {t(request.previousFingerprint ? "ssh.hostKey.changed" : "ssh.hostKey.first")}
          </h2>
        </div>
        <div className="dialog-body kbi-body">
          <strong>{request.host} · {request.port}</strong>
          <p>{t("ssh.hostKey.verify")}</p>
          {request.previousFingerprint && <div className="kbi-field">
            <span>{t("ssh.hostKey.previous")}</span>
            <code style={{ overflowWrap: "anywhere" }}>{request.previousFingerprint}</code>
          </div>}
          <div className="kbi-field">
            <span>{t("ssh.hostKey.received")}</span>
            <code style={{ overflowWrap: "anywhere" }}>{request.fingerprint}</code>
          </div>
        </div>
        <div className="dialog-actions">
          <button autoFocus onClick={() => answer(false)}>{t("confirm.cancel")}</button>
          <button className="btn-primary" onClick={() => answer(true)}>
            {t(request.previousFingerprint ? "ssh.hostKey.replace" : "ssh.hostKey.trust")}
          </button>
        </div>
      </div>
    </div>
  );
}
