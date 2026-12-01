using System;
using System.Collections.Generic;
using System.IO;
using CUE4Parse.FileProvider;
using CUE4Parse.UE4.Assets.Exports;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace FF7RMapExtractor;

internal static class UmapLayoutExtractor
{
    private const string FieldLevelPrefix = "End/Content/GameContents/Level/Game/Field/";

    public static void ExtractAll(DefaultFileProvider provider, string rawDir)
    {
        var areaPoints = new Dictionary<string, Dictionary<string, object>>(StringComparer.OrdinalIgnoreCase);
        var areaLayerBounds = new Dictionary<string, List<object>>(StringComparer.OrdinalIgnoreCase);
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        int scannedUmaps = 0;

        foreach (var kv in provider.Files)
        {
            if (!seen.Add(kv.Key)) continue;
            if (!ShouldScanUmap(kv.Key, out string area, out string relSub)) continue;

            scannedUmaps++;
            if (!areaPoints.TryGetValue(area, out var pts))
            {
                pts = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
                areaPoints[area] = pts;
            }
            if (!areaLayerBounds.TryGetValue(area, out var bounds))
            {
                bounds = new List<object>();
                areaLayerBounds[area] = bounds;
            }

            bool isNaviLayer = relSub.Contains("NaviMap", StringComparison.OrdinalIgnoreCase);
            ScanPackage(provider, kv.Key, relSub, isNaviLayer, pts, bounds);
        }

        int writtenAreas = 0;
        foreach (var (area, pts) in areaPoints)
        {
            string outDir = Path.Combine(rawDir, "Field", area);
            Directory.CreateDirectory(outDir);
            File.WriteAllText(
                Path.Combine(outDir, "LayoutPositions.json"),
                JsonConvert.SerializeObject(pts, Formatting.Indented));

            if (areaLayerBounds.TryGetValue(area, out var bounds) && bounds.Count > 0)
            {
                File.WriteAllText(
                    Path.Combine(outDir, "layer_bounds.json"),
                    JsonConvert.SerializeObject(bounds, Formatting.Indented));
            }
            writtenAreas++;
        }

        Console.WriteLine($"[UmapLayout] Scanned {scannedUmaps} umaps -> {writtenAreas} area LayoutPositions.json files.");
    }

    private static bool ShouldScanUmap(string key, out string area, out string relSub)
    {
        area = string.Empty;
        relSub = string.Empty;
        if (!key.EndsWith(".umap", StringComparison.OrdinalIgnoreCase)) return false;
        if (!key.StartsWith(FieldLevelPrefix, StringComparison.OrdinalIgnoreCase)) return false;

        string sub = key.Substring(FieldLevelPrefix.Length);
        int slash = sub.IndexOf('/');
        if (slash <= 0) return false;

        area = sub.Substring(0, slash);
        relSub = sub.Substring(slash + 1);

        if (relSub.StartsWith("State/", StringComparison.OrdinalIgnoreCase)) return true;
        if (relSub.StartsWith("PlannerLevelSet/", StringComparison.OrdinalIgnoreCase)) return true;
        if (!relSub.Contains('/') &&
            (relSub.Equals($"{area}_Layout.umap", StringComparison.OrdinalIgnoreCase) ||
             relSub.Equals($"{area}.umap", StringComparison.OrdinalIgnoreCase)))
        {
            return true;
        }
        return false;
    }

    private static void ScanPackage(
        DefaultFileProvider provider,
        string umapKey,
        string relSub,
        bool isNaviLayer,
        Dictionary<string, object> pts,
        List<object> bounds)
    {
        try
        {
            string pkgPath = umapKey.Substring(0, umapKey.Length - ".umap".Length);
            var pkg = provider.LoadPackage(pkgPath);
            if (pkg.ExportsLazy == null) return;

            var navCollector = isNaviLayer ? new NaviMapVolumeCollector() : null;
            foreach (var lazy in pkg.ExportsLazy)
            {
                UObject? exp;
                try { exp = lazy.Value; }
                catch { continue; }
                if (exp == null) continue;

                string type = exp.ExportType;
                if (type == "EndLayoutObjectPack")
                {
                    ExtractLayoutPack(exp, pts);
                }
                else if (type is "SceneComponent" or "BoxComponent" or "StaticMeshComponent" or "SphereComponent" or "CapsuleComponent")
                {
                    ExtractComponentLocation(exp, relSub, false, pts, bounds);
                }
                else if (navCollector != null)
                {
                    navCollector.InspectExport(exp, relSub);
                }
            }
            navCollector?.EmitBounds(bounds);
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[UmapWarn] {umapKey}: {ex.Message}");
        }
    }

    private static void ExtractLayoutPack(UObject exp, Dictionary<string, object> pts)
    {
        var obj = JObject.Parse(JsonConvert.SerializeObject(exp));
        var tps = obj["Properties"]?["TargetPoints"] as JArray;
        if (tps == null) return;

        foreach (var item in tps)
        {
            string? key = item["Key"]?.Value<string>();
            var tr = item["Value"]?["Translation"];
            if (string.IsNullOrWhiteSpace(key) || tr == null) continue;

            float x = tr["X"]?.Value<float>() ?? 0f;
            float y = tr["Y"]?.Value<float>() ?? 0f;
            float z = tr["Z"]?.Value<float>() ?? 0f;
            pts.TryAdd(key, new { x, y, z });
        }
    }

    private static void ExtractComponentLocation(
        UObject exp,
        string relSub,
        bool isNaviLayer,
        Dictionary<string, object> pts,
        List<object> bounds)
    {
        var obj = JObject.Parse(JsonConvert.SerializeObject(exp));
        var props = obj["Properties"];
        if (props == null) return;

        var loc = props["RelativeLocation"];
        if (loc == null) return;

        float x = loc["X"]?.Value<float>() ?? 0f;
        float y = loc["Y"]?.Value<float>() ?? 0f;
        float z = loc["Z"]?.Value<float>() ?? 0f;

        string? outerName = exp.Outer?.Name.Text;
        if (!string.IsNullOrWhiteSpace(outerName) &&
            !outerName.StartsWith("PersistentLevel", StringComparison.OrdinalIgnoreCase))
        {
            pts.TryAdd(outerName, new { x, y, z });
        }

        if (isNaviLayer)
        {
            var ext = props["BoxExtent"];
            float ez = ext?["Z"]?.Value<float>() ?? 0f;
            if (ez > 0f)
            {
                bounds.Add(new { level = relSub, minZ = z - ez, maxZ = z + ez, centerZ = z });
            }
        }
    }
}
