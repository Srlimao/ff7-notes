using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using CUE4Parse.FileProvider;
using CUE4Parse.UE4.Objects.UObject;
using Newtonsoft.Json;

namespace FF7RMapExtractor;

internal static class EndDataObjectParser
{
    private sealed record PropDef(string Name, byte Type);

    public static bool TryExport(DefaultFileProvider provider, string uassetKey, string outJsonPath)
    {
        string pkgPath = uassetKey.Substring(0, uassetKey.Length - ".uasset".Length);
        string uexpKey = pkgPath + ".uexp";
        if (!provider.Files.ContainsKey(uexpKey))
        {
            return false;
        }

        var pkg = provider.LoadPackage(pkgPath);
        FNameEntrySerialized[] nameMap = pkg.NameMap;
        byte[] uexp = provider.SaveAsset(uexpKey);

        using var ms = new MemoryStream(uexp);
        using var br = new BinaryReader(ms);

        // FF7 Remake EndDataObject .uexp header: 0x0A bytes + entriesCount + propsCount
        br.ReadBytes(0x0A);
        int entriesCount = br.ReadInt32();
        int propsCount = br.ReadInt32();

        var props = new List<PropDef>(propsCount);
        for (int i = 0; i < propsCount; i++)
        {
            string name = ReadFName(br, nameMap);
            byte type = br.ReadByte();
            props.Add(new PropDef(name, type));
        }

        var entries = new List<Dictionary<string, object?>>(entriesCount);
        for (int i = 0; i < entriesCount; i++)
        {
            var entry = new Dictionary<string, object?>
            {
                ["$tag"] = ReadFName(br, nameMap)
            };

            foreach (var prop in props)
            {
                if (prop.Name.EndsWith("_Array", StringComparison.Ordinal))
                {
                    int len = br.ReadInt32();
                    var list = new List<object?>(Math.Max(0, len));
                    for (int j = 0; j < len; j++)
                    {
                        list.Add(ReadPropValue(br, nameMap, prop.Type, isArray: true));
                    }
                    entry[prop.Name] = list;
                }
                else
                {
                    entry[prop.Name] = ReadPropValue(br, nameMap, prop.Type, isArray: false);
                }
            }

            entries.Add(entry);
        }

        Directory.CreateDirectory(Path.GetDirectoryName(outJsonPath)!);
        var payload = new
        {
            props = props.ConvertAll(p => new { name = p.Name, type = p.Type }),
            entries
        };
        File.WriteAllText(outJsonPath, JsonConvert.SerializeObject(payload, Formatting.Indented));
        return true;
    }

    private static object? ReadPropValue(BinaryReader br, FNameEntrySerialized[] nameMap, byte type, bool isArray)
    {
        return type switch
        {
            1 => isArray ? br.ReadByte() != 0 : br.ReadInt32() != 0,
            2 or 3 => br.ReadByte(),
            4 => br.ReadInt16(),
            7 => br.ReadInt32(),
            9 => br.ReadSingle(),
            10 => ReadFString(br),
            11 => ReadFName(br, nameMap),
            _ => throw new InvalidDataException($"Unknown FF7R EndDataObject property type {type} at 0x{br.BaseStream.Position:X}")
        };
    }

    private static string ReadFName(BinaryReader br, FNameEntrySerialized[] nameMap)
    {
        int index = br.ReadInt32();
        int number = br.ReadInt32();
        string baseName = (index >= 0 && index < nameMap.Length) ? nameMap[index].Name ?? $"Idx_{index}" : $"Idx_{index}";
        return number > 0 ? $"{baseName}_{number - 1}" : baseName;
    }

    private static string ReadFString(BinaryReader br)
    {
        int len = br.ReadInt32();
        if (len == 0) return string.Empty;
        if (len > 0)
        {
            byte[] bytes = br.ReadBytes(len);
            return Encoding.UTF8.GetString(bytes).TrimEnd('\0');
        }
        int charCount = -len;
        byte[] wbytes = br.ReadBytes(charCount * 2);
        return Encoding.Unicode.GetString(wbytes).TrimEnd('\0');
    }
}
