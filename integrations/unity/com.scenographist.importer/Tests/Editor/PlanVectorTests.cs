// The cases Python runs in integrations/core/tests/test_plan.py. NOT YET RUN: no C# compiler or Unity was available.
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Newtonsoft.Json.Linq;
using NUnit.Framework;
using Scenographist.Core;

namespace Scenographist.Tests
{
    public class PlanVectorTests
    {
        static readonly JObject Vectors = JObject.Parse(File.ReadAllText(Path.GetFullPath("Packages/com.scenographist.importer/Tests/Editor/PlanVectors.json")));
        static IEnumerable<string> Names() => Vectors["cases"].Select(c => (string)c["name"]);

        static JObject Full(JToken given)
        {
            var content = (JObject)Vectors["content"].DeepClone();
            foreach (JProperty p in ((JObject)given).Properties()) content[p.Name] = p.Value.DeepClone();
            return content;
        }

        static JArray Written(Plan plan) => new JArray(plan.Rows.Select(r => new JObject
        {
            ["id"] = r.Id, ["action"] = r.Action, ["reason"] = r.Reason, ["local"] = new JArray(r.Local), ["upstream"] = new JArray(r.Upstream),
            ["apply"] = new JArray(r.Apply), ["conflicts"] = new JArray(r.Conflicts),
        }));

        [TestCaseSource(nameof(Names))]
        public void EverySharedCase(string name)
        {
            JToken test = Vectors["cases"].First(c => (string)c["name"] == name), source = test["source"];
            var ledger = test["ledger"].DeepClone() as JObject;
            if (ledger != null) foreach (JProperty record in ((JObject)ledger["objects"]).Properties()) record.Value["was"] = Full(record.Value["was"]);
            Dictionary<string, JObject> take = ((JObject)test["take"]).Properties().ToDictionary(p => p.Name, p => Full(p.Value));
            IEnumerable<Observed> now = test["now"].Select(n => new Observed { Id = (string)n["id"], Fields = (JObject)n["fields"] });
            Plan plan = Plan.Make(ledger, (string)source["sceneId"], (int)source["revision"], (string)source["digest"], take, now);
            Assert.AreEqual((string)test["status"], plan.Status);
            Assert.AreEqual(test["rows"].ToString(), Written(plan).ToString());
            if (test["choices"] == null) return;
            Dictionary<string, string> choices = ((JObject)test["choices"]).Properties().ToDictionary(p => p.Name, p => (string)p.Value);
            if ((bool?)test["refused"] == true) { Assert.Throws<Refused>(() => plan.Settle(choices, (bool)test["accept"])); return; }
            plan.Settle(choices, (bool)test["accept"]);
            Assert.AreEqual(test["settled"].ToString(), new JArray(plan.Rows.Select(r => new JArray(r.Id, r.Action, new JArray(r.Apply)))).ToString());
        }
    }
}
