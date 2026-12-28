using UnityEngine;

namespace Scenographist
{
    /// <summary>The record of the last import. It is saved with the Unity scene it belongs to.</summary>
    [DisallowMultipleComponent]
    public sealed class ScenographistScene : MonoBehaviour
    {
        public string sceneId;
        [HideInInspector] public string ledger;
    }
}
