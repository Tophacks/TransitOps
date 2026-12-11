// Plain-language answers to "why is this train stopped, what is it waiting for and what happens next" for a live train. Reads simulation
// state only; wording is operator language (no internal ids). Every stage the simulation can report has an answer.
import { stageText, cpName, stopsAhead, fmtClock, serviceLabel } from "./labels.js";

const clock = (t) => (Number.isFinite(t) ? fmtClock(t) : null);
const mins = (s) => Math.max(1, Math.round(s / 60));

/** { state, why, waitingFor, next, moving }: short sentences for a card or tooltip. */
export function explainTrain(world, tr) {
  if (!tr || tr.phase === "gone") return { state: "Left the network", why: "This train has finished its working and left the modelled railway.", waitingFor: null, next: null, moving: false };
  const t = world.t, ahead = stopsAhead(tr, { t }), nextStop = ahead.next, moving = !!tr.moving || Math.abs(tr.v ?? 0) > 0.3;
  const stopDep = tr.trip?.stops?.[tr.stopIdx ?? -1]?.dep, dep = Number.isFinite(stopDep) && stopDep + (tr.lateS ?? 0) >= t - 120 ? stopDep + Math.max(0, tr.lateS ?? 0) : (tr.notBefore >= t ? tr.notBefore : tr.waitUntil >= t ? tr.waitUntil : null), depClock = Number.isFinite(dep) && dep < 1e9 ? clock(dep) : null, here = (() => { try { const [, st] = world._frontEdge(tr); return world.placeNameAt(st[0]); } catch { return null; } })();
  const nextTxt = nextStop ? `Next stop ${nextStop.name} at ${nextStop.etaClock ?? nextStop.schedClock ?? "—"}.` : null;
  const out = (state, why, waitingFor, next) => ({ state, why, waitingFor, next: next ?? nextTxt, moving });
  if (tr.holdDep) return out("Held at the platform", `Control is holding this departure: ${String(tr.holdDep).replace(/^held by /, "")}.`, "Control releasing the hold", nextStop ? `When released it continues to ${nextStop.name}.` : null);
  switch (tr.stage) {
    case "at_stop": case "line_stop": {
      const late = depClock ? `Scheduled to leave at ${depClock}.` : "Ready to leave once the doors have closed.";
      return out(`Stopped${here ? ` at ${here}` : ""}`, "Boarding and unloading passengers.", depClock ? `Departure time (${depClock})` : "Doors closing", late);
    }
    case "wait_depart": return out("Ready to depart", "Doors are closed and the crew is ready.", "A clear route from the signal", nextTxt);
    case "wait_route": case "line_hold": {
      const since = tr.holdSince != null ? ` for ${mins(t - tr.holdSince)} min` : "";
      return out(`Waiting${since}`, "The track ahead is not clear yet. The signalling system only lets a train move once the next section is free and reserved for it.", "The line ahead to clear, then a signal", "It will move off as soon as the signal clears.");
    }
    case "wait_assign": return out("Holding for a platform", "Every suitable platform at the station is occupied.", "A platform to become free", nextStop ? `Then it stops at ${nextStop.name}.` : null);
    case "approach": return out(moving ? "Approaching the station" : "Stopped outside the station", moving ? "Slowing for the platform." : "Waiting for the signal into the station.", moving ? null : "The signal into the station", nextTxt);
    case "turning": return out("Changing ends", "The crew is walking to the other cab to take the train back.", "The crew to reach the other cab", tr.trip?.dest ? `Then it works the next service${depClock ? ` at ${depClock}` : ""}.` : null);
    case "line_idle": case "stabled": {
      const next = (tr.set?.trips ?? []).slice(tr.tripIdx ?? 0).find((x) => x.state !== "cancelled" && x.dep > t - 60);
      return out("Standing, no service now", "This train has finished its working and is parked until its next one.", next ? `Its next departure (${clock(next.dep)})` : "A new working", next ? `Next: ${serviceLabel(next, { train: tr }).primary} from ${cpName(next.origin)} at ${clock(next.dep)}.` : "No further working today.");
    }
    case "yard_work": return out("Being serviced in a yard", "Fuelling, cleaning and inspection before it returns to service.", "The yard work to finish", "Then it returns to a platform for its next working.");
    case "shunting": return out("Shunting", "Being moved within a yard or station to be coupled or repositioned.", "The shunting move to finish", null);
    case "line_depart": case "line_run": case "moving": default:
      return out(moving ? "Under way" : (stageText(tr.stage) || "Stopped"), moving ? "Running to its next stop." : "Waiting for a signal.", moving ? null : "A signal to clear", nextTxt);
  }
}
