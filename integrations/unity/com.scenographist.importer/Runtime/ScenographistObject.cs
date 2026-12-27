using UnityEngine;

namespace Scenographist
{
    /// <summary>Which Scenographist object a GameObject is. A re-import finds it by this, never by its name.</summary>
    [DisallowMultipleComponent]
    public sealed class ScenographistObject : MonoBehaviour
    {
        public string sceneId;
        public string objectId;
        public string takeDigest;
    }
}
