using System;
using Newtonsoft.Json.Linq;

namespace Scenographist.Core
{
    /// <summary>Nothing was changed. The message is a sentence for the person at the editor.</summary>
    public sealed class Refused : Exception
    {
        public Refused(string message) : base(message) { }
    }

    /// <summary>
    /// The scene's frame: metres, Y up, right-handed, R = Rz * Ry * Rx in degrees. The same as frames.py.
    /// Unity is left-handed: glTFast turns (x, y, z) into (-x, y, z).
    /// </summary>
    public static class Frames
    {
        static readonly string[] Axes = { "x", "y", "z" };

        public static double[] Vector(JToken v) => new[] { (double)v["x"], (double)v["y"], (double)v["z"] };
        public static double[] Size(JToken v) => new[] { (double)v["width"], (double)v["height"], (double)v["depth"] };
        public static JObject Named(double[] v) => new JObject { ["x"] = v[0], ["y"] = v[1], ["z"] = v[2] };

        public static double[,] Rotation(double[] deg)
        {
            double r = Math.PI / 180;
            double cx = Math.Cos(deg[0] * r), sx = Math.Sin(deg[0] * r), cy = Math.Cos(deg[1] * r), sy = Math.Sin(deg[1] * r), cz = Math.Cos(deg[2] * r), sz = Math.Sin(deg[2] * r);
            return new[,]
            {
                { cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx },
                { sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx },
                { -sy, cy * sx, cy * cx },
            };
        }

        public static double[] Euler(double[,] m)
        {
            double r = 180 / Math.PI, s = Math.Max(-1, Math.Min(1, -m[2, 0]));
            if (Math.Abs(s) < 1 - 1e-12) return new[] { Math.Atan2(m[2, 1], m[2, 2]) * r, Math.Asin(s) * r, Math.Atan2(m[1, 0], m[0, 0]) * r };
            return new[] { Math.Atan2(-m[1, 2], m[1, 1]) * r, Math.Asin(s) * r, 0 };
        }

        public static double[,] FromQuaternion(double x, double y, double z, double w)
        {
            double n = Math.Sqrt(x * x + y * y + z * z + w * w);
            x /= n; y /= n; z /= n; w /= n;
            return new[,]
            {
                { 1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w) },
                { 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w) },
                { 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y) },
            };
        }

        /// <summary>Within 0.0001 degrees, whichever three angles spell it.</summary>
        public static bool SameTurn(double[] a, double[] b)
        {
            double[,] p = Rotation(a), q = Rotation(b);
            double sum = 0;
            for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) sum += (p[i, j] - q[i, j]) * (p[i, j] - q[i, j]);
            return 2 * Math.Asin(Math.Min(1, Math.Sqrt(sum / 8))) <= 1e-4 * Math.PI / 180;
        }

        /// <summary>A Unity transform as the scene writes it.</summary>
        public static JObject FromUnity(double[] position, double[] quaternion, double[] scale) => new JObject
        {
            ["position_m"] = Named(new[] { 0 - position[0], position[1], position[2] }),
            ["rotation_deg"] = Named(Euler(FromQuaternion(quaternion[0], -quaternion[1], -quaternion[2], quaternion[3]))),
            ["size_m"] = new JObject { ["width"] = scale[0], ["height"] = scale[1], ["depth"] = scale[2] },
        };

        /// <summary>A collision node inside its object's one-metre cube, or null if it is turned another way.</summary>
        public static JObject PieceInBox(JToken pose, JToken node)
        {
            double[,] turn = Rotation(Vector(pose["rotation_deg"]));
            JToken q = node["rotation"];
            double[,] own = FromQuaternion((double)q[0], (double)q[1], (double)q[2], (double)q[3]);
            double[] at = Vector(pose["position_m"]), size = Size(pose["size_m"]);
            JArray position = new JArray(), scale = new JArray();
            for (int i = 0; i < 3; i++)
            {
                double apart = 0;
                for (int k = 0; k < 3; k++)
                {
                    if (Math.Abs(turn[i, k] - own[i, k]) > 1e-5) return null;
                    apart += turn[k, i] * ((double)node["translation"][k] - at[k]);
                }
                position.Add(Math.Round(apart / size[i], 6));
                scale.Add(Math.Round((double)node["scale"][i] / size[i], 6));
            }
            return new JObject { ["position"] = position, ["scale"] = scale };
        }

        /// <summary>
        /// Where Studio shows a generated model: one scale to fit the object's box, centred, on the box's base.
        /// Bounds and answer are in Unity's axes. The answer is inside the object's one-metre cube.
        /// </summary>
        public static void FitInBox(double[] size, double[] low, double[] high, out double[] position, out double[] scale)
        {
            double fit = double.MaxValue;
            for (int i = 0; i < 3; i++)
            {
                if (high[i] <= low[i]) throw new Refused("A generated model has no volume, so it cannot be placed.");
                fit = Math.Min(fit, size[i] / (high[i] - low[i]));
            }
            position = new double[3];
            scale = new double[3];
            for (int i = 0; i < 3; i++)
            {
                double rest = i == 1 ? ((high[1] - low[1]) * fit - size[1]) / 2 : 0;
                position[i] = (rest - fit * (low[i] + high[i]) / 2) / size[i];
                scale[i] = fit / size[i];
            }
        }
    }
}
