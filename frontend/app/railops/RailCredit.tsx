import pin from "../../lib/railops/upstream/pin.json";

export default function RailCredit() {
  return <footer className="railCredit">
    <a href={pin.repository + "/tree/" + pin.commit}>RailwayAssets by Tophacks</a>
    {" · "}<a href="https://creativecommons.org/licenses/by-nc-sa/4.0/">CC BY-NC-SA 4.0</a>
    {" · Original vehicle models, track geometry, physics and consist data. Landing image resized and converted to WebP."}
  </footer>;
}
