import { DAILY_XP_CAP } from "../../xp/domain";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useXP } from "../../xp/provider";
import { useLocalization, type TranslationKey } from "../../localization";
import { Panel, s } from "../ui/primitives";
import { Action } from "../training/controls";
import type { XPView } from "../../xp/controller";
function reason(status: XPView["status"]): TranslationKey {
  switch (status) {
    case "loading":
      return "xp.loading";
    case "session-unavailable":
      return "xp.sessionUnavailable";
    case "migration-required":
      return "xp.migration";
    case "corrupt-or-unsupported":
      return "xp.corrupt";
    case "evidence-conflict":
      return "xp.conflict";
    default:
      return "xp.unavailable";
  }
}
const blocked = (status: XPView["status"]) =>
  !["uninitialized", "inactive", "migration-interrupted", "active"].includes(
    status,
  );
export function XPHome() {
  const xp = useXP(),
    { tr, number } = useLocalization();
  const [confirm, setConfirm] = useState(false);
  const active = !!xp.summary?.activatedAt;
  return (
    <View testID="xp-home">
      <Panel title={tr("xp.title")}>
        {active && xp.summary && (
          <>
            <Text style={s.sectionTitle}>
              {tr("xp.level", { level: number(xp.summary.level) })}
            </Text>
            <Text testID="xp-total" style={s.muted}>
              {tr("xp.total", { xp: number(xp.summary.totalXP) })}
            </Text>
            {xp.stale && <Text style={s.fine}>{tr("xp.stale")}</Text>}
          </>
        )}
        {blocked(xp.status) ? (
          <Text accessibilityLiveRegion="polite" style={s.muted}>
            {tr(reason(xp.status))}
          </Text>
        ) : !active ? (
          <>
            <Text style={s.muted}>{tr("xp.inactive")}</Text>
            {confirm ? (
              <View style={{ gap: 12 }}>
                <Text style={s.fine}>{tr("xp.activationExplanation")}</Text>
                <Action
                  label={tr("xp.confirm")}
                  disabled={xp.busy}
                  onPress={() => {
                    void xp.activate().then(() => setConfirm(false));
                  }}
                />
                <Action
                  label={tr("common.cancel")}
                  disabled={xp.busy}
                  onPress={() => setConfirm(false)}
                />
              </View>
            ) : (
              <Action
                label={tr("xp.activate")}
                disabled={xp.busy}
                onPress={() => setConfirm(true)}
              />
            )}
          </>
        ) : (
          <Text style={s.fine}>{tr("xp.policy")}</Text>
        )}
        {xp.busy && (
          <Text accessibilityLiveRegion="polite" style={s.fine}>
            {tr("xp.processing")}
          </Text>
        )}
        {(xp.error || blocked(xp.status)) && xp.status !== "loading" && (
          <Action
            label={tr("xp.retry")}
            disabled={xp.busy}
            onPress={() => {
              void xp.retry();
            }}
          />
        )}
      </Panel>
    </View>
  );
}
export function WorkoutXP({ sessionId }: { sessionId: string }) {
  const xp = useXP(),
    { tr, number } = useLocalization();
  const { inspect, release } = xp;
  useEffect(() => {
    void inspect(sessionId);
    return () => release(sessionId);
  }, [sessionId, inspect, release]);
  const detail = xp.sessions[sessionId];
  let text: TranslationKey;
  if (blocked(xp.status)) text = reason(xp.status);
  else if (!xp.summary?.activatedAt) text = "xp.inactive";
  else if (xp.busy) text = "xp.processing";
  else if (detail?.kind === "saved") text = "xp.saved";
  else if (detail?.kind === "excluded") text = "xp.excluded";
  else if (detail?.kind === "conflict") text = "xp.conflict";
  else if (detail?.kind === "unavailable") text = "xp.unavailable";
  else text = "xp.pending";
  return (
    <View testID="workout-xp">
      <Panel title={tr("xp.title")}>
        <Text accessibilityLiveRegion="polite" style={s.muted}>
          {tr(text)}
        </Text>
        {!xp.busy && !blocked(xp.status) && detail?.kind === "saved" && (
          <>
            <Text style={s.fine}>
              {tr(
                detail.eligibleSets === 0
                  ? "xp.noEligible"
                  : detail.dayXP === DAILY_XP_CAP
                    ? "xp.cap"
                    : "xp.receiptNote",
              )}
            </Text>
            {xp.summary && (
              <Text style={s.fine}>
                {tr("xp.total", { xp: number(xp.summary.totalXP) })}
              </Text>
            )}
          </>
        )}
        {[
          "xp.pending",
          "xp.unavailable",
          "xp.conflict",
          "xp.sessionUnavailable",
        ].includes(text) && (
          <Action
            label={tr("xp.retry")}
            disabled={xp.busy}
            onPress={() => {
              void xp.retry();
            }}
          />
        )}
      </Panel>
    </View>
  );
}
