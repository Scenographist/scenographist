using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Scenographist.Core
{
    /// <summary>
    /// An engine pack that matches its receipt, byte for byte. The same checks as package.py. A published take
    /// is not read here: it has no collision or detail levels, and its digest needs JavaScript's number format.
    /// </summary>
    public sealed class EnginePack
    {
        const int MaxFiles = 512, MaxJson = 8 * 1024 * 1024, MaxObjects = 10000;
        const long MaxBytes = 256L * 1024 * 1024;
        public const string Layout = "engine/scene.glb", Collision = "engine/collision.glb", ManifestPath = "engine/manifest.json";

        public string SceneId, Take, Digest;
        public int Revision;
        public List<string> Notes = new List<string>();
        public Dictionary<string, byte[]> Files;
        public Dictionary<string, JObject> Objects = new Dictionary<string, JObject>();
        /// <summary>The node that draws an object, and the nodes of its collision, by name.</summary>
        public Dictionary<string, string> Node = new Dictionary<string, string>();
        public Dictionary<string, List<string>> Pieces = new Dictionary<string, List<string>>();
        public Dictionary<string, List<string>> Models = new Dictionary<string, List<string>>();

        public static string Sha256(byte[] data)
        {
            using (SHA256 sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(data)).Replace("-", "").ToLowerInvariant();
        }

        public static bool SafePath(string path) =>
            !string.IsNullOrEmpty(path) && path.Length <= 300 && path.IsNormalized(NormalizationForm.FormC) && !Regex.IsMatch(path, "[\\\\:%?#*\"<>|\\x00-\\x1f\\x7f]")
            && path.Split('/').All(p => p.Length > 0 && p[0] != '.' && p[p.Length - 1] != '.' && p[p.Length - 1] != ' '
                && !Regex.IsMatch(p, @"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant));

        static JToken ReadJson(byte[] data, string where)
        {
            try
            {
                using (var reader = new JsonTextReader(new StringReader(new UTF8Encoding(false, true).GetString(data))) { DateParseHandling = DateParseHandling.None, MaxDepth = 64 })
                {
                    JToken token = JToken.ReadFrom(reader, new JsonLoadSettings { DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error });
                    if (reader.Read()) throw new JsonReaderException("more than one value");
                    return token;
                }
            }
            catch (Exception e) when (e is JsonException || e is ArgumentException) { throw new Refused($"{where} is not readable JSON."); }
        }

        /// <summary>Canonical JSON of a receipt, which holds text and whole numbers only.</summary>
        static void Canonical(JToken token, StringBuilder to)
        {
            switch (token.Type)
            {
                case JTokenType.Object:
                    to.Append('{');
                    bool first = true;
                    foreach (JProperty p in ((JObject)token).Properties().OrderBy(p => p.Name, StringComparer.Ordinal))
                    {
                        if (!first) to.Append(',');
                        first = false;
                        Quote(p.Name, to);
                        to.Append(':');
                        Canonical(p.Value, to);
                    }
                    to.Append('}');
                    break;
                case JTokenType.Array:
                    to.Append('[');
                    for (int i = 0; i < ((JArray)token).Count; i++) { if (i > 0) to.Append(','); Canonical(token[i], to); }
                    to.Append(']');
                    break;
                case JTokenType.String: Quote((string)token, to); break;
                case JTokenType.Integer: to.Append(((long)token).ToString(CultureInfo.InvariantCulture)); break;
                case JTokenType.Boolean: to.Append((bool)token ? "true" : "false"); break;
                case JTokenType.Null: to.Append("null"); break;
                default: throw new Refused("The receipt cannot be read.");
            }
        }

        static void Quote(string text, StringBuilder to)
        {
            to.Append('"');
            foreach (char c in text)
            {
                int at = "\"\\\b\f\n\r\t".IndexOf(c);
                if (at >= 0) to.Append('\\').Append("\"\\bfnrt"[at]);
                else if (c < ' ') to.Append("\\u").Append(((int)c).ToString("x4"));
                else to.Append(c);
            }
            to.Append('"');
        }

        public static string DigestOf(JToken token)
        {
            var text = new StringBuilder();
            Canonical(token, text);
            return Sha256(new UTF8Encoding(false).GetBytes(text.ToString()));
        }

        public static EnginePack Read(string zip, string receiptPath)
        {
            if (!File.Exists(receiptPath)) throw new Refused("Choose the pack's receipt. An engine pack does not list its own digests.");
            if (new FileInfo(receiptPath).Length > MaxJson) throw new Refused("The receipt is too large.");
            var receipt = ReadJson(File.ReadAllBytes(receiptPath), "The receipt") as JObject;
            if (receipt?["receipt"] is JObject inner)
            {
                if (receipt["revoked"] != null && receipt["revoked"].Type != JTokenType.Null) throw new Refused("This receipt was revoked. Ask for the current package.");
                if (receipt["digest"] != null && (string)receipt["digest"] != DigestOf(inner)) throw new Refused("The receipt was changed after it was issued.");
                receipt = inner;
            }
            if (receipt == null || (string)receipt["format"] != "scenographist.package-receipt/1" || (string)receipt["pack"] != "engine")
                throw new Refused("This is not the receipt of an engine pack.");
            try
            {
                var pack = new EnginePack { Files = ReadFiles(zip, (JArray)receipt["files"]) };
                pack.SceneId = (string)receipt["source"]["sceneId"];
                pack.Revision = (int)receipt["source"]["revision"];
                pack.Take = (string)receipt["source"]["take"]["name"];
                pack.Notes.AddRange((receipt["limitations"] as JArray ?? new JArray()).Select(n => (string)n));
                pack.Digest = DigestOf(new JArray(pack.Files.OrderBy(f => f.Key, StringComparer.Ordinal).Select(f => new JArray(f.Key, Sha256(f.Value)))));
                pack.ReadObjects();
                return pack;
            }
            catch (Exception e) when (e is NullReferenceException || e is InvalidCastException || e is ArgumentException || e is KeyNotFoundException || e is FormatException || e is OverflowException || e is InvalidOperationException || e is IndexOutOfRangeException)
            {
                throw new Refused("The package or its receipt cannot be read.");
            }
        }

        static Dictionary<string, byte[]> ReadFiles(string zip, JArray rows)
        {
            if (rows.Count == 0 || rows.Count > MaxFiles) throw new Refused("The list of files cannot be read.");
            var files = new Dictionary<string, byte[]>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            long total = 0;
            foreach (JToken row in rows)
            {
                var path = (string)row["path"];
                if (!SafePath(path)) throw new Refused("The package names an unsafe path.");
                if (!seen.Add(path)) throw new Refused($"The package names {path} twice.");
                if ((long)row["bytes"] < 0 || (total += (long)row["bytes"]) > MaxBytes) throw new Refused("The package is larger than 256 MB.");
            }
            try
            {
                using (ZipArchive archive = ZipFile.OpenRead(zip))
                {
                    if (archive.Entries.Count > MaxFiles) throw new Refused($"The package holds more than {MaxFiles} files.");
                    var entries = new Dictionary<string, ZipArchiveEntry>(StringComparer.OrdinalIgnoreCase);
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        if (!SafePath(entry.FullName)) throw new Refused("The package names an unsafe path.");
                        if (entries.ContainsKey(entry.FullName)) throw new Refused($"The package names {entry.FullName} twice.");
                        if ((entry.ExternalAttributes >> 16 & 0xF000) == 0xA000) throw new Refused($"{entry.FullName} is a link.");
                        if (!rows.Any(r => (string)r["path"] == entry.FullName)) throw new Refused($"The package holds a file it does not list: {entry.FullName}.");
                        entries.Add(entry.FullName, entry);
                    }
                    foreach (JToken row in rows)
                    {
                        var path = (string)row["path"];
                        var size = (int)row["bytes"];
                        if (!entries.TryGetValue(path, out ZipArchiveEntry entry)) throw new Refused($"The package is missing {path}.");
                        var data = new byte[size];
                        using (Stream stream = entry.Open())
                        {
                            int at = 0, read;
                            while (at < size && (read = stream.Read(data, at, size - at)) > 0) at += read;
                            if (at != size || stream.ReadByte() != -1 || Sha256(data) != (string)row["sha256"])
                                throw new Refused($"{path} is not the file the package lists. Download it again.");
                        }
                        files[path] = data;
                    }
                }
            }
            catch (Exception e) when (e is InvalidDataException || e is IOException || e is NotSupportedException || e is UnauthorizedAccessException) { throw new Refused("This is not a readable ZIP file."); }
            return files;
        }

        static JObject Glb(byte[] data, string path, out int binary)
        {
            if (data.Length < 20 || BitConverter.ToUInt32(data, 0) != 0x46546C67 || BitConverter.ToUInt32(data, 4) != 2 || BitConverter.ToUInt32(data, 8) != data.Length || BitConverter.ToUInt32(data, 16) != 0x4E4F534A)
                throw new Refused($"{path} is not a complete GLB 2 file.");
            long size = BitConverter.ToUInt32(data, 12);
            if (20 + size > data.Length) throw new Refused($"{path} is not a complete GLB 2 file.");
            binary = (int)(20 + size + 8);
            var doc = (JObject)ReadJson(data.Skip(20).Take((int)size).ToArray(), path);
            foreach (string part in new[] { "buffers", "images" })
                if ((doc[part] as JArray ?? new JArray()).Any(b => b["uri"] != null)) throw new Refused($"{path} points to a file outside itself.");
            return doc;
        }

        static string Geometry(JObject doc, byte[] data, int binary, JToken node)
        {
            var parts = new MemoryStream();
            foreach (JToken primitive in doc["meshes"][(int)node["mesh"]]["primitives"])
                foreach (JToken index in new[] { primitive["attributes"]["POSITION"], primitive["indices"] })
                {
                    if (index == null) continue;
                    JToken accessor = doc["accessors"][(int)index], view = doc["bufferViews"][(int)accessor["bufferView"]];
                    int width = (int)accessor["componentType"] == 5126 || (int)accessor["componentType"] == 5125 ? 4 : (int)accessor["componentType"] >= 5122 ? 2 : 1;
                    int size = (int)accessor["count"] * width * ((string)accessor["type"] == "VEC3" ? 3 : 1);
                    parts.Write(data, binary + ((int?)view["byteOffset"] ?? 0) + ((int?)accessor["byteOffset"] ?? 0), size);
                }
            return Sha256(parts.ToArray());
        }

        void ReadObjects()
        {
            var manifest = (JObject)ReadJson(Files[ManifestPath], ManifestPath);
            if ((string)manifest["engine"] != "unity6") throw new Refused("This pack was made for another engine. Export it again for Unity 6.");
            if ((string)manifest["units"] != "metres" || (string)manifest["upAxis"] != "Y" || (string)manifest["handedness"] != "right") throw new Refused("The engine pack uses axes or units this version cannot read.");
            if ((string)manifest["scene"]["id"] != SceneId || (int)manifest["scene"]["revision"] != Revision) throw new Refused("The receipt is for another scene or revision.");
            JObject layout = Glb(Files[Layout], Layout, out int binary);
            bool solid = Files.ContainsKey(Collision);
            if (((string)manifest["collision"] != null) != solid) throw new Refused("The manifest and the files disagree about collision.");
            var solids = solid ? Glb(Files[Collision], Collision, out _)["nodes"].ToLookup(n => (string)n["extras"]["objectId"]) : Enumerable.Empty<JToken>().ToLookup(n => "");
            var nodes = layout["nodes"].Where(n => n["extras"]?["id"] != null).ToLookup(n => (string)n["extras"]["id"]);
            var rows = (JArray)manifest["objects"];
            if (rows.Count == 0 || rows.Count > MaxObjects) throw new Refused("The list of objects cannot be read.");
            foreach (JToken row in rows)
            {
                var id = (string)row["id"];
                if (string.IsNullOrEmpty(id) || Objects.ContainsKey(id)) throw new Refused("The package has an object with no id, or two with one id.");
                if (nodes[id].Count() != 1) throw new Refused($"{Layout} does not hold {id} exactly once.");
                JToken node = nodes[id].First(), paint = node["mesh"] == null ? null : layout["materials"][(int)layout["meshes"][(int)node["mesh"]]["primitives"][0]["material"]]["pbrMetallicRoughness"];
                if ((string)row["renderNode"] != (string)node["name"]) throw new Refused("This engine pack is from an older export. Export it again.");
                JToken listed = row["collision"];
                Pieces[id] = listed == null || listed.Type == JTokenType.Null ? new List<string>() : (listed["nodes"] ?? new JArray(listed["node"])).Select(n => (string)n).ToList();
                if (!Pieces[id].SequenceEqual(solids[id].Select(n => (string)n["name"]))) throw new Refused($"The collision file and the manifest disagree about {id}.");
                var collision = new JArray();
                foreach (JToken n in solids[id])
                {
                    JObject piece = Frames.PieceInBox(row, n) ?? throw new Refused($"The collision of {id} is turned another way than the object.");
                    piece["shape"] = n["extras"]["shape"].DeepClone();
                    collision.Add(piece);
                }
                var model = (string)row["mesh"];
                Models[id] = model == null || !Files.ContainsKey(model) ? new List<string>() : new[] { model }.Concat(row["lods"].Select(l => (string)l)).ToList();
                foreach (string path in Models[id]) Glb(Files[path], path, out _);
                if (Frames.Size(row["size_m"]).Any(s => !(s > 0))) throw new Refused($"The package's entry for {id} cannot be read.");
                Node[id] = (string)node["name"];
                Objects[id] = new JObject
                {
                    ["name"] = (string)row["name"], ["position_m"] = row["position_m"].DeepClone(), ["rotation_deg"] = row["rotation_deg"].DeepClone(), ["size_m"] = row["size_m"].DeepClone(),
                    ["material"] = new JObject
                    {
                        ["id"] = paint == null ? null : node["extras"]["materialId"]?.DeepClone(),
                        ["look"] = paint == null ? null : new JArray(paint["baseColorFactor"], paint["roughnessFactor"], paint["metallicFactor"]),
                    },
                    ["geometry"] = node["mesh"] == null ? null : Geometry(layout, Files[Layout], binary, node),
                    ["model"] = Models[id].Count == 0 ? null : new JObject { ["files"] = new JArray(Models[id].Select(p => Sha256(Files[p]))), ["box"] = row["size_m"].DeepClone() },
                    ["collision"] = collision,
                };
            }
        }
    }
}
