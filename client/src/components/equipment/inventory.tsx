// What the designer placed and what will be seen of it (#1156).
import { inventoryProblems, stageInventory, type InventoryRow } from "@shared/equipment/inventory";
import type { Scene } from "@shared/scene";
import { objectRenderers } from "@/components/studio/renderers";
import "./renderers";
import "@/components/lens/renderers";

const VIEW: Record<InventoryRow["view"], string> = { drawn: "Drawn", hidden: "Hidden", box: "Plain box: no shape for this type" };
const RENDER: Record<InventoryRow["render"], string> = { exact: "Exact shape", model: "Own model", "stand-in": "Needs a model", "not drawn": "Not drawn" };
export function StageInventory({ scene, onSelect }: { scene: Scene; onSelect: (id: string, extend: boolean) => void }) {
  const rows = stageInventory(scene, (kind) => objectRenderers.has(kind)), problems = inventoryProblems(rows);
  if (!rows.length) return null;
  return (
    <details className="text-xs" data-testid="stage-inventory">
      <summary className="min-h-9 cursor-pointer py-2 uppercase tracking-wider text-foreground">Component inventory ({rows.length})</summary>
      {problems.length > 0 && <p role="alert" className="text-destructive">{problems.length === 1 ? `${problems[0].name} has` : `${problems.length} components have`} no shape of {problems.length === 1 ? "its" : "their"} own in the 3D view.</p>}
      <div className="max-h-80 overflow-auto">
        <table className="w-full text-left">
          <thead><tr><th scope="col" className="py-1 pr-2">Component</th><th scope="col" className="pr-2">Type</th><th scope="col" className="pr-2">3D view</th><th scope="col">Final render</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t">
                <th scope="row" className="pr-2 font-normal"><button type="button" className="min-h-9 text-left underline" onClick={() => onSelect(r.id, false)}>{r.name}</button></th>
                <td className="pr-2">{r.type}</td><td className={r.view === "box" ? "pr-2 text-destructive" : "pr-2"}>{VIEW[r.view]}</td><td>{RENDER[r.render]}{r.render === "stand-in" && r.reason && <span className="block text-muted-foreground">{r.reason}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>A final render refuses stand-ins, so a piece that needs a model would stop it. Exact shapes are made from your settings, for planning only.</p>
    </details>
  );
}
