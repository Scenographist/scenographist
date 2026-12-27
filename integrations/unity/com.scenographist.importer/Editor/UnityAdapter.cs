// NOT YET OPENED IN UNITY. No compiler or editor has read this file. The rules are in Editor/Core.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;
using Scenographist.Core;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using Object = UnityEngine.Object;

namespace Scenographist.Editor
{
    /// <summary>
    /// One GameObject for each object, with its place and size. Collision pieces and a generated model are its
    /// children, so they move with it. The meshes and materials are the ones glTFast imported.
    /// </summary>
    public sealed class UnityAdapter
    {
        /// <summary>This package's own choice. The manifest lists the detail levels, not when to switch.</summary>
        static float SwitchAt(int level, int count) => level == count - 1 ? 0.01f : 0.5f / (1 << level);
        const string CollisionPart = "collision", ModelPart = "model";
        readonly EnginePack pack;
        ScenographistScene record;

        public UnityAdapter(EnginePack pack)
        {
            this.pack = pack;
            List<ScenographistScene> found = Object.FindObjectsByType<ScenographistScene>(FindObjectsInactive.Include, FindObjectsSortMode.None).Where(s => s.sceneId == pack.SceneId).ToList();
            if (found.Count > 1) throw new Refused("Two records of this scene are open. Close or delete the copy and try again.");
            record = found.FirstOrDefault();
        }

        public JObject Ledger()
        {
            if (record == null || string.IsNullOrEmpty(record.ledger)) return null;
            try
            {
                JObject ledger = JObject.Parse(record.ledger);
                if ((string)ledger["format"] == Plan.LedgerFormat && (string)ledger["sceneId"] == pack.SceneId) return ledger;
            }
            catch (Newtonsoft.Json.JsonException) { }
            throw new Refused("The record of the last import cannot be read.");
        }

        List<ScenographistObject> Mine() =>
            Object.FindObjectsByType<ScenographistObject>(FindObjectsInactive.Include, FindObjectsSortMode.None).Where(o => o.sceneId == pack.SceneId).ToList();

        static double[] Numbers(Vector3 v) => new double[] { v.x, v.y, v.z };
        static JArray Part(Transform t, Mesh mesh) => new JArray(AssetId(mesh), new JArray(Numbers(t.localPosition)), new JArray(t.localRotation.x, t.localRotation.y, t.localRotation.z, t.localRotation.w), new JArray(Numbers(t.localScale)));
        static IEnumerable<Transform> Parts(GameObject owner, string name) => owner.transform.Cast<Transform>().Where(t => t.name == name).ToList();

        static string AssetId(Object asset) =>
            asset != null && AssetDatabase.TryGetGUIDAndLocalFileIdentifier(asset, out string guid, out long file) ? $"{guid}:{file}" : asset == null ? null : $"scene:{asset.GetInstanceID()}";

        public List<Observed> Observe() => Mine().Select(o =>
        {
            Transform t = o.transform;
            JObject fields = Frames.FromUnity(Numbers(t.position), new double[] { t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w }, Numbers(t.lossyScale));
            fields["name"] = o.name;
            fields["geometry"] = AssetId(o.GetComponent<MeshFilter>() is MeshFilter filter && filter != null ? filter.sharedMesh : null);
            var renderer = o.GetComponent<MeshRenderer>();
            fields["material"] = new JObject { ["id"] = new JObject { ["local"] = new JArray(renderer == null ? new string[0] : renderer.sharedMaterials.Select(AssetId).ToArray()) }, ["look"] = null };
            fields["collision"] = new JArray(Parts(o.gameObject, CollisionPart).Select(p => Part(p, p.GetComponent<MeshCollider>() is MeshCollider c && c != null ? c.sharedMesh : null)));
            fields["model"] = new JArray(Parts(o.gameObject, ModelPart).Select(p =>
            {
                JArray part = Part(p, null);
                part.Add(p.GetComponent<LODGroup>() is LODGroup group && group != null ? group.lodCount : 1);
                return part;
            }));
            return new Observed { Id = o.objectId, Fields = fields };
        }).ToList();

        // ---------------------------------------------------------------- import

        /// <summary>Copies the pack's GLB files into a folder of their own and lets glTFast import them.</summary>
        string Store()
        {
            string root = $"Assets/Scenographist/{Regex.Replace(pack.SceneId, "[^A-Za-z0-9_-]", "_")}/r{pack.Revision}_{pack.Digest.Substring(0, 8)}";
            // The same bytes as an earlier import of this revision: use what is there.
            foreach (KeyValuePair<string, byte[]> file in pack.Files.Where(f => f.Key.EndsWith(".glb", StringComparison.Ordinal)))
            {
                string path = $"{root}/{file.Key}";
                if (File.Exists(path) && EnginePack.Sha256(File.ReadAllBytes(path)) == EnginePack.Sha256(file.Value)) continue;
                if (File.Exists(path)) throw new Refused($"{path} was changed. Move it away and try again.");
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                File.WriteAllBytes(path, file.Value);
                AssetDatabase.ImportAsset(path, ImportAssetOptions.ForceSynchronousImport);
            }
            return root;
        }

        static GameObject Asset(string path) =>
            AssetDatabase.LoadAssetAtPath<GameObject>(path) ?? throw new Refused($"Unity could not import {Path.GetFileName(path)}. Check that glTFast is installed. Nothing in the scene was changed.");

        static Dictionary<string, Transform> ByName(GameObject asset, IEnumerable<string> names)
        {
            var wanted = new HashSet<string>(names);
            var found = new Dictionary<string, Transform>();
            foreach (Transform t in asset.GetComponentsInChildren<Transform>(true).Where(t => wanted.Contains(t.name)))
            {
                if (found.ContainsKey(t.name)) throw new Refused($"Unity made two objects of {t.name}. Nothing in the scene was changed.");
                found[t.name] = t;
            }
            if (found.Count != wanted.Count) throw new Refused($"Unity imported {found.Count} of {wanted.Count} parts. Nothing in the scene was changed.");
            return found;
        }

        public void Apply(Plan plan, ICollection<string> remove)
        {
            List<PlanRow> changing = plan.Rows.Where(r => r.Action == "add" || r.Action == "update").ToList();
            // Everything that can fail comes before the first change to the open scene.
            string root = changing.Count > 0 ? Store() : null;
            Dictionary<string, Transform> looks = changing.Count > 0 ? ByName(Asset($"{root}/{EnginePack.Layout}"), changing.Select(r => pack.Node[r.Id])) : null;
            List<string> pieces = changing.SelectMany(r => pack.Pieces[r.Id]).ToList();
            Dictionary<string, Transform> solids = pieces.Count > 0 ? ByName(Asset($"{root}/{EnginePack.Collision}"), pieces) : new Dictionary<string, Transform>();
            Dictionary<string, List<GameObject>> models = changing.ToDictionary(r => r.Id, r => pack.Models[r.Id].Select(p => Asset($"{root}/{p}")).ToList());
            JObject before = Ledger();

            Undo.IncrementCurrentGroup();
            Undo.SetCurrentGroupName("Import from Scenographist");
            int group = Undo.GetCurrentGroup();
            try
            {
                if (record == null)
                {
                    var owner = new GameObject("Scenographist");
                    Undo.RegisterCreatedObjectUndo(owner, "Import from Scenographist");
                    record = owner.AddComponent<ScenographistScene>();
                    record.sceneId = pack.SceneId;
                }
                Dictionary<string, ScenographistObject> here = Mine().GroupBy(o => o.objectId).Where(g => g.Count() == 1).ToDictionary(g => g.Key, g => g.First());
                foreach (PlanRow row in changing)
                {
                    if (row.Action == "add") here[row.Id] = Create(row.Id);
                    Change(here[row.Id], row, looks[pack.Node[row.Id]], pack.Pieces[row.Id].Select(n => solids[n]).ToList(), models[row.Id]);
                }
                foreach (string id in remove) Undo.DestroyObjectImmediate(here[id].gameObject);
                JObject after = plan.Next(before, pack.SceneId, pack.Revision, pack.Digest, pack.Objects, Observe(), remove);
                foreach (ScenographistObject o in Mine().Where(o => (string)after["objects"][o.objectId]?["digest"] == pack.Digest && o.takeDigest != pack.Digest))
                {
                    Undo.RecordObject(o, "Import from Scenographist");
                    o.takeDigest = pack.Digest;
                }
                Undo.RecordObject(record, "Import from Scenographist");
                record.ledger = after.ToString(Newtonsoft.Json.Formatting.None);
                EditorUtility.SetDirty(record);
                EditorSceneManager.MarkSceneDirty(record.gameObject.scene);
            }
            catch
            {
                Undo.RevertAllDownToGroup(group);
                throw;
            }
            Undo.CollapseUndoOperations(group);
        }

        ScenographistObject Create(string id)
        {
            var made = new GameObject();
            Undo.RegisterCreatedObjectUndo(made, "Import from Scenographist");
            made.transform.SetParent(record.transform, true);
            var tag = made.AddComponent<ScenographistObject>();
            tag.sceneId = pack.SceneId;
            tag.objectId = id;
            return tag;
        }

        void Change(ScenographistObject target, PlanRow row, Transform look, List<Transform> solids, List<GameObject> models)
        {
            GameObject o = target.gameObject;
            JObject content = pack.Objects[row.Id];
            Undo.RegisterFullObjectHierarchyUndo(o, "Import from Scenographist");
            bool Has(string field) => row.Apply.Contains(field);
            if (Has("name")) o.name = (string)content["name"];
            // glTFast has already turned the file's axes into Unity's.
            if (Has("position_m")) o.transform.position = look.position;
            if (Has("rotation_deg")) o.transform.rotation = look.rotation;
            if (Has("size_m")) o.transform.localScale = look.lossyScale;
            var source = look.GetComponent<MeshFilter>();
            if (Has("geometry"))
            {
                if (source == null) { Drop(o.GetComponent<MeshRenderer>()); Drop(o.GetComponent<MeshFilter>()); }
                else Need<MeshFilter>(o).sharedMesh = source.sharedMesh;
            }
            if (source != null && (Has("material") || o.GetComponent<MeshRenderer>() == null)) Need<MeshRenderer>(o).sharedMaterials = look.GetComponent<MeshRenderer>().sharedMaterials;
            if (Has("collision"))
            {
                foreach (Transform old in Parts(o, CollisionPart)) Undo.DestroyObjectImmediate(old.gameObject);
                for (int i = 0; i < solids.Count; i++)
                {
                    JToken piece = content["collision"][i], at = piece["position"], size = piece["scale"];
                    GameObject part = Child(o, CollisionPart, new Vector3(-(float)at[0], (float)at[1], (float)at[2]), new Vector3((float)size[0], (float)size[1], (float)size[2]));
                    var collider = part.AddComponent<MeshCollider>();
                    collider.sharedMesh = solids[i].GetComponent<MeshFilter>().sharedMesh;
                    collider.convex = true;
                }
            }
            if (Has("model")) Model(o, content, models);
        }

        static void Model(GameObject o, JObject content, List<GameObject> levels)
        {
            foreach (Transform old in Parts(o, ModelPart)) Undo.DestroyObjectImmediate(old.gameObject);
            if (o.GetComponent<MeshRenderer>() is MeshRenderer box && box != null) box.enabled = levels.Count == 0;
            if (levels.Count == 0) return;
            GameObject holder = Child(o, ModelPart, Vector3.zero, Vector3.one);
            // Measured before it has a parent, so its bounds are the model's own.
            List<GameObject> made = levels.Select(l => (GameObject)PrefabUtility.InstantiatePrefab(l)).ToList();
            Bounds bounds = made[0].GetComponentsInChildren<Renderer>().Select(r => r.bounds).Aggregate((a, b) => { a.Encapsulate(b); return a; });
            Frames.FitInBox(Frames.Size(content["size_m"]), Numbers(bounds.min), Numbers(bounds.max), out double[] at, out double[] scale);
            foreach (GameObject level in made) level.transform.SetParent(holder.transform, false);
            holder.transform.localPosition = new Vector3((float)at[0], (float)at[1], (float)at[2]);
            holder.transform.localScale = new Vector3((float)scale[0], (float)scale[1], (float)scale[2]);
            var group = holder.AddComponent<LODGroup>();
            group.SetLODs(made.Select((m, i) => new LOD(SwitchAt(i, made.Count), m.GetComponentsInChildren<Renderer>())).ToArray());
            group.RecalculateBounds();
        }

        static GameObject Child(GameObject parent, string name, Vector3 position, Vector3 scale)
        {
            var child = new GameObject(name);
            Undo.RegisterCreatedObjectUndo(child, "Import from Scenographist");
            child.transform.SetParent(parent.transform, false);
            child.transform.localPosition = position;
            child.transform.localScale = scale;
            return child;
        }

        static T Need<T>(GameObject o) where T : Component
        {
            var found = o.GetComponent<T>();
            return found != null ? found : Undo.AddComponent<T>(o);
        }

        static void Drop(Component c)
        {
            if (c != null) Undo.DestroyObjectImmediate(c);
        }
    }
}
