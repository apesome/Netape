export interface HostProtocolOption {
  id: string;
  canTransfer?: boolean;
}

const sameId = (left: string, right: string) =>
  left.toUpperCase() === right.toUpperCase();

/** Resolve a global host-type selection against the currently available protocols. */
export function resolveHostProtocol<T extends HostProtocolOption>(
  preferred: string,
  protocols: readonly T[],
  fallback = "SSH",
): string {
  const available = protocols.find(protocol => sameId(protocol.id, preferred));
  if (available) return available.id;
  return protocols.find(protocol => sameId(protocol.id, fallback))?.id
    ?? protocols[0]?.id
    ?? fallback;
}

/**
 * Transfer pages only offer transfer-capable protocols. A non-transferable
 * global selection therefore falls back to SSH without changing that global
 * selection in the other host views.
 */
export function resolveTransferProtocol<T extends HostProtocolOption>(
  preferred: string,
  protocols: readonly T[],
): string {
  const transferable = protocols.filter(protocol => protocol.canTransfer);
  const selected = transferable.find(protocol => sameId(protocol.id, preferred));
  if (selected) return selected.id;
  return transferable.find(protocol => sameId(protocol.id, "SSH"))?.id
    ?? transferable[0]?.id
    ?? "SSH";
}
