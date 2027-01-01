// NOT YET OPENED IN UNITY. No compiler or editor has read this file.
using System.Collections.Generic;
using System.Linq;
using Scenographist.Core;
using UnityEditor;
using UnityEngine;

namespace Scenographist.Editor
{
    /// <summary>Choose a pack and its receipt, see what would change, choose where both sides changed, import.</summary>
    public sealed class ImportWindow : EditorWindow
    {
        static readonly string[] Answers = { "Decide later", "Keep mine", "Use the pack's" }, Values = { null, "mine", "theirs" };
        string zip = "", receipt = "", message = "";
        EnginePack pack;
        Plan plan;
        readonly Dictionary<string, int> choices = new Dictionary<string, int>();
        readonly HashSet<string> remove = new HashSet<string>();
        Vector2 scroll;

        [MenuItem("Tools/Scenographist/Import engine pack")]
        static void Open() => GetWindow<ImportWindow>("Scenographist");

        static string Choose(string label, string path, string extension)
        {
            using (new EditorGUILayout.HorizontalScope())
            {
                EditorGUILayout.LabelField(label, path);
                if (!GUILayout.Button("Choose", GUILayout.Width(80))) return path;
                string chosen = EditorUtility.OpenFilePanel(label, "", extension);
                return string.IsNullOrEmpty(chosen) ? path : chosen;
            }
        }

        void Check()
        {
            var adapter = new UnityAdapter(pack);
            // A door or window that cuts its wall draws nothing. Unity gets the hole, not a GameObject.
            Dictionary<string, Newtonsoft.Json.Linq.JObject> drawn = pack.Objects.Where(o => !Plan.Nothing(o.Value["geometry"])).ToDictionary(o => o.Key, o => o.Value);
            plan = Plan.Make(adapter.Ledger(), pack.SceneId, pack.Revision, pack.Digest, drawn, adapter.Observe());
        }

        void Try(System.Action action)
        {
            try { message = ""; action(); }
            catch (Refused refused) { message = refused.Message; }
        }

        void OnGUI()
        {
            zip = Choose("Engine pack (.zip)", zip, "zip");
            receipt = Choose("Its receipt (.json)", receipt, "json");
            if (GUILayout.Button("Check")) Try(() =>
            {
                plan = null;
                choices.Clear();
                remove.Clear();
                pack = EnginePack.Read(zip, receipt);
                Check();
            });
            if (message != "") EditorGUILayout.HelpBox(message, MessageType.Warning);
            if (plan == null) return;
            EditorGUILayout.LabelField($"{pack.Take}, revision {pack.Revision}: {plan.Status.Replace('_', ' ')}");
            scroll = EditorGUILayout.BeginScrollView(scroll);
            foreach (PlanRow row in plan.Rows.Where(r => r.Action != "unchanged"))
            {
                string parts = string.Join(", ", (row.Conflicts.Count > 0 ? row.Conflicts : row.Action == "edited_locally" ? row.Local : row.Apply).Take(8));
                EditorGUILayout.LabelField(row.Id, $"{row.Action.Replace('_', ' ')}{(row.Reason == null ? "" : ", " + row.Reason.Replace('_', ' '))}. {parts}");
                if (row.Action == "conflict" || row.Action == "edited_locally")
                    choices[row.Id] = EditorGUILayout.Popup(" ", choices.TryGetValue(row.Id, out int at) ? at : 0, Answers);
                if (row.Action == "removed_upstream" && EditorGUILayout.Toggle("Delete here", remove.Contains(row.Id))) remove.Add(row.Id);
                else remove.Remove(row.Id);
            }
            EditorGUILayout.EndScrollView();
            EditorGUILayout.HelpBox("Not carried: lights, cameras, cues, sound, navigation and spawn points.\n" + string.Join("\n", pack.Notes), MessageType.Info);
            bool ask = plan.Status == "older" || plan.Status == "same_revision_differs";
            if (GUILayout.Button(ask ? "Import it anyway" : "Import")) Try(() =>
            {
                Dictionary<string, string> answers = choices.Where(c => c.Value > 0).ToDictionary(c => c.Key, c => Values[c.Value]);
                Check(); // The scene may have changed since the list was made.
                foreach (string id in remove)
                    if (!plan.Rows.Any(r => r.Id == id && r.Action == "removed_upstream")) throw new Refused("Something changed here since the list was made. Check the pack again.");
                plan.Settle(answers, ask);
                new UnityAdapter(pack).Apply(plan, remove.ToList());
                choices.Clear();
                remove.Clear();
                Check();
                message = "Imported.";
            });
        }
    }
}
