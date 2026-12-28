// Editor script for the Unity run in docs/geometry-qualification.md. Not yet run in Unity.
// It reads the imported objects and writes readback.json. It changes no asset and saves no scene.
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using UnityEditor;
using UnityEngine;

public static class ScenographistReadback
{
    [System.Serializable] class Probes { public Vector3[] points; }

    [MenuItem("Tools/Scenographist/Write readback")]
    static void Write()
    {
        string folder = EditorUtility.OpenFolderPanel("Folder with expected.json", "", "");
        var scene = GameObject.Find("scene");
        var collision = GameObject.Find("collision");
        if (string.IsNullOrEmpty(folder) || scene == null || collision == null)
        {
            Debug.LogError("Place both imported files at the origin, named scene and collision, then choose the package folder.");
            return;
        }
        var json = new StringBuilder("{\"engine\":\"Unity\",\"version\":\"" + Application.unityVersion + "\",\"importer\":\"glTFast " + ImporterVersion() + "\",\"files\":{");
        // Unity adds a .meta beside each file when the folder is inside Assets. Those are not part of the package.
        var files = System.Array.FindAll(Directory.GetFiles(Path.Combine(folder, "engine")), f => !f.EndsWith(".meta"));
        System.Array.Sort(files, System.StringComparer.Ordinal);
        for (int i = 0; i < files.Length; i++)
            json.Append(i > 0 ? "," : "").Append("\"engine/" + Path.GetFileName(files[i]) + "\":\"" + Digest(files[i]) + "\"");
        json.Append("},\"visual\":[");
        bool first = true;
        foreach (var filter in scene.GetComponentsInChildren<MeshFilter>())
        {
            var min = Vector3.positiveInfinity;
            var max = Vector3.negativeInfinity;
            foreach (var v in filter.sharedMesh.vertices)
            {
                var p = filter.transform.TransformPoint(v);
                min = Vector3.Min(min, p);
                max = Vector3.Max(max, p);
            }
            json.Append(first ? "" : ",").Append("{\"node\":\"" + filter.name.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\",\"min\":" + Row(min) + ",\"max\":" + Row(max) + "}");
            first = false;
        }
        var added = new List<MeshCollider>();
        foreach (var filter in collision.GetComponentsInChildren<MeshFilter>())
        {
            var collider = filter.gameObject.AddComponent<MeshCollider>();
            collider.sharedMesh = filter.sharedMesh;
            collider.convex = true;
            added.Add(collider);
        }
        Physics.SyncTransforms();
        json.Append("],\"collisionPieces\":" + added.Count + ",\"probes\":[");
        var probes = JsonUtility.FromJson<Probes>(File.ReadAllText(Path.Combine(folder, "probes.json"))).points;
        for (int i = 0; i < probes.Length; i++)
        {
            bool hit = false;
            foreach (var c in Physics.OverlapSphere(probes[i], 0.001f)) hit |= added.Contains(c as MeshCollider);
            json.Append(i > 0 ? "," : "").Append(hit ? "true" : "false");
        }
        foreach (var c in added) Object.DestroyImmediate(c);
        File.WriteAllText(Path.Combine(folder, "readback.json"), json.Append("]}").ToString());
        Debug.Log("Wrote readback.json");
    }

    static string ImporterVersion()
    {
        var info = UnityEditor.PackageManager.PackageInfo.FindForAssetPath("Packages/com.unity.cloud.gltfast");
        return info == null ? "unknown" : info.version;
    }

    static string Row(Vector3 v) => "[" + string.Join(",", System.Array.ConvertAll(new[] { v.x, v.y, v.z }, n => n.ToString("R", System.Globalization.CultureInfo.InvariantCulture))) + "]";

    static string Digest(string path)
    {
        using (var sha = SHA256.Create())
            return System.BitConverter.ToString(sha.ComputeHash(File.ReadAllBytes(path))).Replace("-", "").ToLowerInvariant();
    }
}
