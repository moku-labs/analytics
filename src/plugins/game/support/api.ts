/**
 * @file game plugin — `support`: the `mailto:` link with the technical block of §11 and the player
 * id (spec 04). The contract is on `SupportApi` in `types.ts`.
 */
import type { RecordsApi } from "../modules";
import type { Scope, SupportApi } from "../types";

/**
 * Builds `app.analytics.support`.
 *
 * @param scope - The module scope.
 * @param records - The records module, for `support.opened`.
 * @returns The support module.
 */
export function createSupportApi(scope: Scope, records: RecordsApi): SupportApi {
  const { config, state, seams } = scope;

  const mailto: SupportApi["mailto"] = () => {
    const support = config.schema.support;
    if (support === undefined) return "";
    const device = seams.device();
    const player = state.core.consent ? state.identity.player : undefined;
    const lines = [
      "",
      "",
      "---",
      `Game: ${config.version} (${config.build})`,
      `Platform: ${device.platform} ${device.os}`.trim(),
      `Device: ${device.device ?? "unknown"}`,
      `Session: ${state.sessions.session?.id ?? "none"}`,
      `Player: ${player ?? "none"}`,
      `Last error: ${state.errors.lastError === "" ? "none" : state.errors.lastError}`
    ];
    records.add("support.opened", "info", "support", {});
    const subject = encodeURIComponent(support.subject);
    return `mailto:${support.address}?subject=${subject}&body=${encodeURIComponent(lines.join("\n"))}`;
  };

  return { mailto };
}
