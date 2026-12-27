using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Scenographist.Core
{
    public sealed class PlanRow
    {
        public string Id, Action = "unchanged", Reason;
        public List<string> Local = new List<string>(), Upstream = new List<string>(), Apply = new List<string>(), Conflicts = new List<string>();
    }

    public sealed class Observed
    {
        public string Id;
        public JObject Fields;
    }

    /// <summary>
    /// What a re-import would do. These are the rules of integrations/core/scenographist_core/plan.py, which
    /// explains them; PlanVectors.json holds both to the same cases.
    /// </summary>
    public sealed class Plan
    {
        public const string LedgerFormat = "scenographist.import-ledger/1";
        public static readonly string[] Fields = { "name", "position_m", "rotation_deg", "size_m", "material", "geometry", "model", "collision" };

        public string Status;
        public List<PlanRow> Rows = new List<PlanRow>();

        static bool Number(JToken t) => t.Type == JTokenType.Integer || t.Type == JTokenType.Float;

        /// <summary>Json.NET keeps a null string as a String token, so the type alone does not tell.</summary>
        public static bool Nothing(JToken t) => t == null || t is JValue v && v.Value == null;

        static bool Near(JToken a, JToken b, double limit)
        {
            if (Nothing(a) || Nothing(b)) return Nothing(a) && Nothing(b);
            if (Number(a) && Number(b)) return Math.Abs((double)a - (double)b) <= limit;
            if (a is JArray p && b is JArray q) return p.Count == q.Count && p.Zip(q, (x, y) => Near(x, y, limit)).All(ok => ok);
            if (a is JObject o && b is JObject r) return o.Count == r.Count && o.Properties().All(x => r.ContainsKey(x.Name) && Near(x.Value, r[x.Name], limit));
            return JToken.DeepEquals(a, b);
        }

        public static bool Same(string field, JToken a, JToken b)
        {
            if (a is JObject x && b is JObject y)
            {
                if (field == "rotation_deg") return Frames.SameTurn(Frames.Vector(x), Frames.Vector(y));
                if (field == "position_m" || field == "size_m")
                    return y.Properties().All(p => Math.Abs((double)x[p.Name] - (double)p.Value) <= Math.Max(1e-6, Math.Abs((double)p.Value) * 4e-7));
                if (field == "material") return Near(x["id"], y["id"], 0) && Near(x["look"], y["look"], 1e-5);
            }
            return Near(a, b, 0);
        }

        static string StatusOf(JObject ledger, string sceneId, int revision, string digest)
        {
            if (ledger == null) return "first";
            if ((string)ledger["sceneId"] != sceneId) return "other_scene";
            int last = (int)ledger["revision"];
            if (last != revision) return revision < last ? "older" : "newer";
            return (string)ledger["digest"] == digest ? "same" : "same_revision_differs";
        }

        public static Plan Make(JObject ledger, string sceneId, int revision, string digest, IDictionary<string, JObject> objects, IEnumerable<Observed> observed)
        {
            var plan = new Plan { Status = StatusOf(ledger, sceneId, revision, digest) };
            if (plan.Status == "other_scene") return plan;
            JObject was = ledger?["objects"] as JObject ?? new JObject();
            ILookup<string, JObject> here = observed.ToLookup(o => o.Id, o => o.Fields);
            var ids = new SortedSet<string>(was.Properties().Select(p => p.Name).Concat(objects.Keys).Concat(here.Select(g => g.Key)), StringComparer.Ordinal);
            foreach (string id in ids)
            {
                JObject record = was[id] as JObject;
                objects.TryGetValue(id, out JObject take);
                List<JObject> copies = here[id].ToList();
                if (take == null && (record == null || copies.Count == 0)) continue;
                var row = new PlanRow { Id = id };
                Judge(row, record, take, copies);
                plan.Rows.Add(row);
            }
            return plan;
        }

        static void Judge(PlanRow row, JObject record, JObject take, List<JObject> copies)
        {
            if (copies.Count > 1) { row.Action = "conflict"; row.Reason = "duplicate_id"; return; }
            if (record == null)
            {
                if (copies.Count == 0) { row.Action = "add"; row.Apply.AddRange(Fields); return; }
                row.Action = "conflict"; row.Reason = "no_import_record"; row.Conflicts.AddRange(Fields);
                return;
            }
            var was = (JObject)record["was"];
            if (take != null) row.Upstream.AddRange(Fields.Where(f => !Same(f, take[f], was[f])));
            if (copies.Count == 0)
            {
                row.Action = row.Upstream.Count > 0 ? "conflict" : "edited_locally";
                row.Reason = "deleted_here";
                return;
            }
            JObject now = copies[0], marks = (JObject)record["marks"];
            row.Local.AddRange(Fields.Where(f => now.ContainsKey(f) && !Same(f, now[f], marks.ContainsKey(f) ? marks[f] : was[f])));
            if (take == null)
            {
                row.Action = "removed_upstream";
                row.Reason = row.Local.Count > 0 ? "edited_here" : null;
                return;
            }
            List<string> both = row.Upstream.Where(row.Local.Contains).ToList(), agreed = both.Where(f => Same(f, now[f], take[f])).ToList();
            row.Conflicts.AddRange(both.Except(agreed));
            if (row.Conflicts.Count > 0) { row.Action = "conflict"; row.Reason = "changed_on_both_sides"; return; }
            row.Apply.AddRange(row.Upstream.Except(row.Local));
            row.Action = row.Apply.Count > 0 ? "update" : row.Local.Except(agreed).Any() ? "edited_locally" : "unchanged";
        }

        /// <summary>Writes the person's answers into the plan. "mine" or "theirs"; a conflict with no answer stays held.</summary>
        public void Settle(IDictionary<string, string> choices, bool acceptStatus)
        {
            if (Status == "other_scene") throw new Refused("This package is from another scene. Import it into a new scene.");
            if (Status == "older" && !acceptStatus) throw new Refused("This package is older than the one already imported.");
            if (Status == "same_revision_differs" && !acceptStatus) throw new Refused("This package has the same scene revision as the one already imported, but different contents.");
            foreach (KeyValuePair<string, string> choice in choices)
            {
                PlanRow row = Rows.FirstOrDefault(r => r.Id == choice.Key);
                bool mine = choice.Value == "mine";
                if (!mine && choice.Value != "theirs" || row == null || row.Action != "conflict" && row.Action != "edited_locally" && row.Action != "update")
                    throw new Refused($"There is nothing to choose for {choice.Key}.");
                if (row.Reason == "duplicate_id") throw new Refused($"Two objects here carry the id {row.Id}. Delete the copy, or remove its Scenographist component, then try again.");
                if (mine)
                {
                    if (row.Reason == "no_import_record") throw new Refused($"There is no record of what was imported for {row.Id}. Take the package's version, or remove its Scenographist component.");
                    if (row.Reason != "deleted_here") row.Apply = row.Upstream.Except(row.Local).ToList();
                    row.Action = row.Apply.Count > 0 ? "update" : "edited_locally";
                }
                else if (row.Reason == "deleted_here") { row.Action = "add"; row.Reason = null; row.Apply = Fields.ToList(); }
                else
                {
                    row.Action = "update";
                    row.Reason = null;
                    row.Apply = Fields.Where(f => row.Upstream.Contains(f) || row.Local.Contains(f) || row.Conflicts.Contains(f)).ToList();
                }
                row.Conflicts = new List<string>();
            }
        }

        /// <summary>The record after an import. `now` is what Unity reports once it is done.</summary>
        public JObject Next(JObject ledger, string sceneId, int revision, string digest, IDictionary<string, JObject> objects, IEnumerable<Observed> now, ICollection<string> removed)
        {
            var records = new JObject();
            Dictionary<string, JObject> here = now.GroupBy(o => o.Id).ToDictionary(g => g.Key, g => g.First().Fields);
            foreach (PlanRow row in Rows.Where(r => !removed.Contains(r.Id)))
            {
                var old = ledger?["objects"]?[row.Id] as JObject;
                if (row.Action == "conflict" || row.Action == "removed_upstream")
                {
                    if (old != null) records[row.Id] = old.DeepClone();
                    continue;
                }
                JObject marks = old?["marks"]?.DeepClone() as JObject ?? new JObject();
                if (here.TryGetValue(row.Id, out JObject fields))
                    foreach (JProperty p in fields.Properties())
                        if (row.Action == "add" || row.Apply.Contains(p.Name) || row.Upstream.Contains(p.Name) && row.Local.Contains(p.Name) && Same(p.Name, p.Value, objects[row.Id][p.Name]))
                            marks[p.Name] = p.Value.DeepClone();
                records[row.Id] = new JObject { ["was"] = objects[row.Id].DeepClone(), ["marks"] = marks, ["digest"] = digest };
            }
            return new JObject { ["format"] = LedgerFormat, ["sceneId"] = sceneId, ["revision"] = revision, ["digest"] = digest, ["kind"] = "engine", ["objects"] = records };
        }
    }
}
