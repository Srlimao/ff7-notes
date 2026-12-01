using System;
using System.Collections.Generic;
using System.Linq;
using CUE4Parse.UE4.Assets.Exports;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace FF7RMapExtractor;

internal sealed class NaviMapVolumeCollector
{
    private sealed record BrushData(
        float Lx, float Ly, float Lz,
        float Pitch, float Yaw, float Roll,
        float Sx, float Sy, float Sz,
        string? BodyPath);

    private readonly Dictionary<string, int> _volumes = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, BrushData> _brushesByActor = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, float[]> _bodyLocalBounds = new(StringComparer.OrdinalIgnoreCase);

    public void InspectExport(UObject exp, string levelSubPath)
    {
        switch (exp.ExportType)
        {
            case "EndNaviMapVolume":
                ParseVolume(exp, levelSubPath);
                break;
            case "BrushComponent":
                ParseBrush(exp);
                break;
            case "BodySetup":
                ParseBodySetup(exp);
                break;
        }
    }

    private void ParseVolume(UObject exp, string levelSubPath)
    {
        var obj = JObject.Parse(JsonConvert.SerializeObject(exp));
        var props = obj["Properties"];

        // 1. Most reliable source: VolumePolys[0].TextureName ("U_Map_..._Layer10_Split0")
        string? texName = (props?["VolumePolys"] as JArray)?.FirstOrDefault()?["TextureName"]?.Value<string>();
        if (!string.IsNullOrEmpty(texName))
        {
            int idx = texName.LastIndexOf("_Layer", StringComparison.OrdinalIgnoreCase);
            if (idx >= 0)
            {
                string after = texName.Substring(idx + 6);
                int end = after.IndexOf('_');
                string digits = end > 0 ? after.Substring(0, end) : after;
                if (int.TryParse(digits, out int layerFromTex))
                {
                    _volumes[exp.Name] = layerFromTex;
                    return;
                }
            }
        }

        // 2. Fallback: umap filename ("...NaviMap_Layer0.umap")
        int lIdx = levelSubPath.LastIndexOf("Layer", StringComparison.OrdinalIgnoreCase);
        if (lIdx >= 0)
        {
            string rest = levelSubPath.Substring(lIdx + 5);
            int dot = rest.IndexOf('.');
            string digits = dot > 0 ? rest.Substring(0, dot) : rest;
            if (int.TryParse(digits, out int layerFromFile))
            {
                _volumes[exp.Name] = layerFromFile;
                return;
            }
        }

        // 3. Fallback: LayerNumber enum ("EEndNaviMapLayer::Layer_09", omitted when 0)
        string? layerStr = props?["LayerNumber"]?.Value<string>();
        if (string.IsNullOrEmpty(layerStr))
        {
            _volumes[exp.Name] = 0;
            return;
        }
        int uIdx = layerStr.LastIndexOf('_');
        if (uIdx >= 0 && int.TryParse(layerStr.Substring(uIdx + 1), out int layerNum))
        {
            _volumes[exp.Name] = layerNum;
        }
    }

    private void ParseBrush(UObject exp)
    {
        string? actorName = exp.Outer?.Name.Text;
        if (string.IsNullOrWhiteSpace(actorName)) return;

        var obj = JObject.Parse(JsonConvert.SerializeObject(exp));
        var props = obj["Properties"];
        if (props == null) return;

        var loc = props["RelativeLocation"];
        var rot = props["RelativeRotation"];
        var scl = props["RelativeScale3D"];
        string? bodyPath = props["BrushBodySetup"]?["ObjectPath"]?.Value<string>();

        _brushesByActor[actorName] = new BrushData(
            loc?["X"]?.Value<float>() ?? 0f,
            loc?["Y"]?.Value<float>() ?? 0f,
            loc?["Z"]?.Value<float>() ?? 0f,
            rot?["Pitch"]?.Value<float>() ?? 0f,
            rot?["Yaw"]?.Value<float>() ?? 0f,
            rot?["Roll"]?.Value<float>() ?? 0f,
            scl?["X"]?.Value<float>() ?? 1f,
            scl?["Y"]?.Value<float>() ?? 1f,
            scl?["Z"]?.Value<float>() ?? 1f,
            bodyPath);
    }

    private void ParseBodySetup(UObject exp)
    {
        var obj = JObject.Parse(JsonConvert.SerializeObject(exp));
        var elems = obj["Properties"]?["AggGeom"]?["ConvexElems"] as JArray;
        if (elems == null || elems.Count == 0) return;

        float minX = float.MaxValue, maxX = float.MinValue;
        float minY = float.MaxValue, maxY = float.MinValue;
        float minZ = float.MaxValue, maxZ = float.MinValue;
        bool any = false;

        foreach (var el in elems)
        {
            var verts = el["VertexData"] as JArray;
            if (verts == null) continue;
            foreach (var v in verts)
            {
                float x = v["X"]?.Value<float>() ?? 0f;
                float y = v["Y"]?.Value<float>() ?? 0f;
                float z = v["Z"]?.Value<float>() ?? 0f;
                if (x < minX) minX = x; if (x > maxX) maxX = x;
                if (y < minY) minY = y; if (y > maxY) maxY = y;
                if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
                any = true;
            }
        }

        if (!any) return;
        string outerChain = exp.GetFullName();
        string? outerBrush = exp.Outer?.Name.Text;
        string? outerActor = exp.Outer?.Outer?.Name.Text;
        var box = new[] { minX, maxX, minY, maxY, minZ, maxZ };
        _bodyLocalBounds[outerChain] = box;
        if (!string.IsNullOrEmpty(outerActor) && !string.IsNullOrEmpty(outerBrush))
        {
            _bodyLocalBounds[$"{outerActor}.{outerBrush}.{exp.Name}"] = box;
        }
    }

    public void EmitBounds(List<object> outBounds)
    {
        foreach (var (actorName, layerNum) in _volumes)
        {
            if (!_brushesByActor.TryGetValue(actorName, out var b)) continue;

            float[] lb = [-100f, 100f, -100f, 100f, -100f, 100f];
            string key = $"{actorName}.BrushComponent0.BodySetup";
            foreach (var kv in _bodyLocalBounds)
            {
                if (kv.Key.Contains(actorName, StringComparison.OrdinalIgnoreCase))
                {
                    lb = kv.Value;
                    break;
                }
            }
            _ = key;

            ComputeWorldAabb(b, lb, out float minX, out float maxX, out float minY, out float maxY, out float minZ, out float maxZ);
            outBounds.Add(new { layer = layerNum, minX, maxX, minY, maxY, minZ, maxZ });
        }
    }

    private static void ComputeWorldAabb(
        BrushData b,
        float[] lb,
        out float minX, out float maxX,
        out float minY, out float maxY,
        out float minZ, out float maxZ)
    {
        double rad = Math.PI / 180.0;
        double sp = Math.Sin(b.Pitch * rad), cp = Math.Cos(b.Pitch * rad);
        double sy = Math.Sin(b.Yaw * rad), cy = Math.Cos(b.Yaw * rad);
        double sr = Math.Sin(b.Roll * rad), cr = Math.Cos(b.Roll * rad);

        // UE4 FRotationMatrix axes (rows)
        double m00 = cp * cy, m01 = cp * sy, m02 = sp;
        double m10 = sr * sp * cy - cr * sy, m11 = sr * sp * sy + cr * cy, m12 = -sr * cp;
        double m20 = -(cr * sp * cy + sr * sy), m21 = cy * sr - cr * sp * sy, m22 = cr * cp;

        minX = minY = minZ = float.MaxValue;
        maxX = maxY = maxZ = float.MinValue;

        for (int xi = 0; xi < 2; xi++)
        for (int yi = 0; yi < 2; yi++)
        for (int zi = 0; zi < 2; zi++)
        {
            double lx = lb[xi] * b.Sx;
            double ly = lb[2 + yi] * b.Sy;
            double lz = lb[4 + zi] * b.Sz;

            float wx = (float)(b.Lx + lx * m00 + ly * m10 + lz * m20);
            float wy = (float)(b.Ly + lx * m01 + ly * m11 + lz * m21);
            float wz = (float)(b.Lz + lx * m02 + ly * m12 + lz * m22);

            if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
            if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
            if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz;
        }
    }
}
