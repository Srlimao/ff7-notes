using System;
using System.Collections.Generic;
using System.IO;
using CUE4Parse.Compression;
using CUE4Parse.Encryption.Aes;
using CUE4Parse.FileProvider;
using CUE4Parse.MappingsProvider;
using CUE4Parse.UE4.Assets.Exports;
using CUE4Parse.UE4.Objects.Core.Misc;
using CUE4Parse.UE4.Versions;
using CUE4Parse_Conversion.Textures.BC;
using Newtonsoft.Json;

namespace FF7RMapExtractor;

internal static class Program
{
    private const string PaksDir = @"d:\SteamLibrary\steamapps\common\FINAL FANTASY VII REMAKE\End\Content\Paks";
    private const string AesKeyHex = "0x23989837645C9D28BA58072B2076E895B853A7C9E1C5591B814C4FD2A2D7B782";
    private const string NativeDataDir = @"D:\Apps\FModel\FModelCLI\dist\.data";
    private const string OutputRoot = @"D:\Apps\FF7R-LiveMap";

    private static readonly HashSet<string> ResidentTables = new(StringComparer.OrdinalIgnoreCase)
    {
        "NaviMapInfo", "TreasureSpec", "Item", "Materia", "Equipment",
        "JukeBox", "Location", "LocationResident", "StoryFlag", "MapIconInfo",
        "ShopItem", "ShopList", "Chapter", "Reward", "ObjectLayout"
    };

    private static readonly HashSet<string> FieldTables = new(StringComparer.OrdinalIgnoreCase)
    {
        "ObjectTreasure", "Object", "ObjectLayout", "Placement", "MapIconInfo", "Location", "ItemDropBox", "Reward"
    };

    private static int Main(string[] args)
    {
        bool umapsOnly = Array.Exists(args, a => a.Equals("--umaps-only", StringComparison.OrdinalIgnoreCase));
        InitNativeLibs();

        var provider = new DefaultFileProvider(
            PaksDir,
            SearchOption.AllDirectories,
            new VersionContainer(EGame.GAME_FinalFantasy7Remake),
            StringComparer.OrdinalIgnoreCase);

        var mappingPath = Path.Combine(OutputRoot, "extractor", "Mappings.usmap");
        if (File.Exists(mappingPath))
        {
            provider.MappingsContainer = new FileUsmapTypeMappingsProvider(mappingPath);
        }

        provider.Initialize();
        var key = new FAesKey(AesKeyHex);
        provider.SubmitKey(new FGuid("00000000000000000000000000000000"), key);
        foreach (var vfs in provider.UnloadedVfs)
        {
            provider.SubmitKey(vfs.EncryptionKeyGuid, key);
        }
        provider.Mount();
        Console.WriteLine($"[Extractor] Mounted {provider.Files.Count} files.");

        var mapsDir = Path.Combine(OutputRoot, "public", "maps");
        var rawDir = Path.Combine(OutputRoot, "extractor", "raw_extract");
        Directory.CreateDirectory(mapsDir);
        Directory.CreateDirectory(rawDir);

        UmapLayoutExtractor.ExtractAll(provider, rawDir);
        if (umapsOnly)
        {
            return 0;
        }

        var texSizes = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        int texCount = 0;
        int dataObjCount = 0;
        int txtCount = 0;

        foreach (var kv in provider.Files)
        {
            if (!seen.Add(kv.Key)) continue;
            if (!kv.Key.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;

            if (kv.Key.StartsWith("End/Content/GameContents/Menu/Billboard/Map/", StringComparison.OrdinalIgnoreCase)
                && kv.Key.Contains("Layer", StringComparison.OrdinalIgnoreCase))
            {
                if (FF7RTextureExporter.TryExport(provider, kv.Key, mapsDir, texSizes))
                {
                    texCount++;
                }
                continue;
            }

            if (ClassifyDataObject(kv.Key, out string relDataPath))
            {
                if (EndDataObjectParser.TryExport(provider, kv.Key, Path.Combine(rawDir, relDataPath)))
                {
                    dataObjCount++;
                }
                continue;
            }

            if (ClassifyTextResource(kv.Key, out string relTextPath))
            {
                ExportPackageJson(provider, kv.Key, Path.Combine(rawDir, relTextPath));
                txtCount++;
            }
        }

        File.WriteAllText(
            Path.Combine(rawDir, "texture_sizes.json"),
            JsonConvert.SerializeObject(texSizes, Formatting.Indented));

        Console.WriteLine($"[Extractor] Done: {texCount} map PNGs, {dataObjCount} DataObjects, {txtCount} TextResources.");
        return 0;
    }

    private static void InitNativeLibs()
    {
        OodleHelper.Initialize(Path.Combine(NativeDataDir, OodleHelper.OodleFileName));
        ZlibHelper.Initialize(Path.Combine(NativeDataDir, ZlibHelper.DLL_NAME));
        DetexHelper.Initialize(Path.Combine(NativeDataDir, DetexHelper.DLL_NAME));
    }

    private static bool ClassifyDataObject(string key, out string relPath)
    {
        relPath = string.Empty;
        string noExt = key.Substring(0, key.Length - ".uasset".Length);

        const string resPrefix = "End/Content/GameContents/DataObject/Resident/";
        if (noExt.StartsWith(resPrefix, StringComparison.OrdinalIgnoreCase))
        {
            string name = noExt.Substring(resPrefix.Length);
            if (!name.Contains('/') && ResidentTables.Contains(name))
            {
                relPath = Path.Combine("Resident", name + ".json");
                return true;
            }
        }

        const string fldPrefix = "End/Content/GameContents/DataObject/Field/";
        if (noExt.StartsWith(fldPrefix, StringComparison.OrdinalIgnoreCase))
        {
            string sub = noExt.Substring(fldPrefix.Length);
            var parts = sub.Split('/');
            if (parts.Length == 2 && FieldTables.Contains(parts[1]))
            {
                relPath = Path.Combine("Field", parts[0], parts[1] + ".json");
                return true;
            }
        }

        return false;
    }

    private static bool ClassifyTextResource(string key, out string relPath)
    {
        relPath = string.Empty;
        string noExt = key.Substring(0, key.Length - ".uasset".Length);
        const string txtPrefix = "End/Content/GameContents/Text/US/";
        if (noExt.StartsWith(txtPrefix, StringComparison.OrdinalIgnoreCase))
        {
            string name = noExt.Substring(txtPrefix.Length);
            if (!name.Contains('/'))
            {
                relPath = Path.Combine("Text", name + ".json");
                return true;
            }
        }
        return false;
    }

    private static void ExportPackageJson(DefaultFileProvider provider, string assetKey, string outFile)
    {
        try
        {
            string pkgPath = assetKey.Substring(0, assetKey.Length - ".uasset".Length);
            var pkg = provider.LoadPackage(pkgPath);
            var exports = new List<UObject>();
            if (pkg.ExportsLazy != null)
            {
                foreach (var lazy in pkg.ExportsLazy)
                {
                    try
                    {
                        if (lazy.Value != null) exports.Add(lazy.Value);
                    }
                    catch
                    {
                    }
                }
            }

            Directory.CreateDirectory(Path.GetDirectoryName(outFile)!);
            File.WriteAllText(outFile, JsonConvert.SerializeObject(exports, Formatting.Indented));
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[TxtFail] {assetKey}: {ex.Message}");
        }
    }
}
