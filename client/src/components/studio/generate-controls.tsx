import { useState } from "react";
import { styleOptions, generationMaterialOptions as materials } from "@shared/schema";
import { Textarea } from "@/components/ui/textarea";
export function GenerateControls() {
  const [prompt, setPrompt] = useState(""),
    [style, setStyle] = useState(""),
    [material, setMaterial] = useState("");
  return (
    <fieldset className="space-y-2 border-t pt-4">
      <legend className="text-xs font-mono">Generate parameters</legend>
      <label className="block text-xs">
        Prompt
        <Textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Describe this object's appearance"
        />
      </label>
      <label className="block text-xs">
        Style
        <select
          className="block w-full bg-background border p-2"
          value={style}
          onChange={(e) => setStyle(e.target.value)}
        >
          <option value="">No style</option>
          {styleOptions.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </label>
      <label className="block text-xs">
        Material
        <select
          className="block w-full bg-background border p-2"
          value={material}
          onChange={(e) => setMaterial(e.target.value)}
        >
          <option value="">No material</option>
          {materials.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </label>
      <p className="text-xs text-muted-foreground">
        Per-object generation and pricing arrive with Dress. No model call is
        made here.
      </p>
    </fieldset>
  );
}

export function ParameterChoices({
  options,
  values,
  onToggle,
  testIdPrefix,
}: {
  options: readonly string[];
  values: string[];
  onToggle: (value: string) => void;
  testIdPrefix?: string;
}) {
  return (
    <div className="flex flex-wrap gap-1">
      {options.map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={values.includes(value)}
          className={`rounded-sm border px-2 py-1 text-xs capitalize ${values.includes(value) ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
          onClick={() => onToggle(value)}
          data-testid={testIdPrefix ? `${testIdPrefix}-${value}` : undefined}
        >
          {value.replaceAll("-", " ")}
        </button>
      ))}
    </div>
  );
}
