using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using AssetRipper.TextureDecoder.Bc;
using CUE4Parse.FileProvider;
using CUE4Parse.UE4.Assets.Exports.Texture;
using CUE4Parse_Conversion.Textures;

namespace FF7RMapExtractor;

internal static class FF7RTextureExporter
{
    public static bool TryExport(
        DefaultFileProvider provider,
        string uassetKey,
        string mapsDir,
        Dictionary<string, object> texSizes)
    {
        try
        {
            string pkgPath = uassetKey.Substring(0, uassetKey.Length - ".uasset".Length);
            var parts = pkgPath.Split('/');
            if (parts.Length < 7) return false;
            string area = parts[5];
            string texName = parts[^1];

            string areaDir = Path.Combine(mapsDir, area);
            Directory.CreateDirectory(areaDir);
            string outPng = Path.Combine(areaDir, texName + ".png");
            if (File.Exists(outPng))
            {
                string uexpKeySkip = pkgPath + ".uexp";
                byte[] uexpSkip = provider.SaveAsset(uexpKeySkip);
                int pfPosSkip = FindPixelFormatOffset(uexpSkip);
                if (pfPosSkip >= 16)
                {
                    int w = BitConverter.ToInt32(uexpSkip, pfPosSkip - 16);
                    int h = BitConverter.ToInt32(uexpSkip, pfPosSkip - 12);
                    int pfLenSkip = BitConverter.ToInt32(uexpSkip, pfPosSkip - 4);
                    string fmt = Encoding.ASCII.GetString(uexpSkip, pfPosSkip, pfLenSkip - 1).TrimEnd('\0');
                    texSizes[$"{area}/{texName}.png"] = new { width = w, height = h, format = fmt };
                    return true;
                }
            }

            string uexpKey = pkgPath + ".uexp";
            if (!provider.Files.ContainsKey(uexpKey)) return false;

            byte[] uexp = provider.SaveAsset(uexpKey);
            int pfPos = FindPixelFormatOffset(uexp);
            if (pfPos < 16)
            {
                Console.WriteLine($"[TexFail] {uassetKey}: PF_ header not found");
                return false;
            }

            int sizeX = BitConverter.ToInt32(uexp, pfPos - 16);
            int sizeY = BitConverter.ToInt32(uexp, pfPos - 12);
            int pfLen = BitConverter.ToInt32(uexp, pfPos - 4);
            if (sizeX <= 0 || sizeY <= 0 || pfLen <= 3 || pfPos + pfLen + 32 > uexp.Length)
            {
                Console.WriteLine($"[TexFail] {uassetKey}: invalid dimensions {sizeX}x{sizeY}");
                return false;
            }

            string format = Encoding.ASCII.GetString(uexp, pfPos, pfLen - 1).TrimEnd('\0');
            int afterPf = pfPos + pfLen;
            uint bulkFlags = BitConverter.ToUInt32(uexp, afterPf + 12);
            long offsetInFile = BitConverter.ToInt64(uexp, afterPf + 24);
            int mip0Start = afterPf + 32;

            int mip0Bytes = ComputeMip0ByteSize(format, sizeX, sizeY);
            if (mip0Bytes <= 0)
            {
                Console.WriteLine($"[TexFail] {uassetKey}: unsupported format {format}");
                return false;
            }

            byte[] mip0;
            if ((bulkFlags & 0x100u) != 0 || mip0Start + mip0Bytes > uexp.Length)
            {
                string ubulkKey = pkgPath + ".ubulk";
                if (!provider.Files.ContainsKey(ubulkKey))
                {
                    Console.WriteLine($"[TexFail] {uassetKey}: missing .ubulk (flags=0x{bulkFlags:X})");
                    return false;
                }
                byte[] ubulk = provider.SaveAsset(ubulkKey);
                if (offsetInFile < 0 || offsetInFile + mip0Bytes > ubulk.Length)
                {
                    Console.WriteLine($"[TexFail] {uassetKey}: .ubulk range out of bounds");
                    return false;
                }
                mip0 = new byte[mip0Bytes];
                Buffer.BlockCopy(ubulk, (int)offsetInFile, mip0, 0, mip0Bytes);
            }
            else
            {
                mip0 = new byte[mip0Bytes];
                Buffer.BlockCopy(uexp, mip0Start, mip0, 0, mip0Bytes);
            }

            byte[] bgra = DecodeToBgra32(format, mip0, sizeX, sizeY);
            var ctex = new CTexture(sizeX, sizeY, EPixelFormat.PF_B8G8R8A8, bgra);
            byte[] png = ctex.Encode(ETextureFormat.Png, false, out _);
            if (png.Length == 0) return false;

            File.WriteAllBytes(outPng, png);

            texSizes[$"{area}/{texName}.png"] = new { width = sizeX, height = sizeY, format };
            return true;
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[TexFail] {uassetKey}: {ex.Message}");
            return false;
        }
    }

    private static int FindPixelFormatOffset(byte[] data)
    {
        int limit = Math.Min(data.Length - 8, 512);
        for (int i = 16; i < limit; i++)
        {
            if (data[i] == (byte)'P' && data[i + 1] == (byte)'F' && data[i + 2] == (byte)'_')
            {
                return i;
            }
        }
        return -1;
    }

    private static int ComputeMip0ByteSize(string format, int w, int h)
    {
        int bw = Math.Max(4, w);
        int bh = Math.Max(4, h);
        return format switch
        {
            "PF_DXT1" => (bw * bh) / 2,
            "PF_DXT5" or "PF_BC7" or "PF_BC5" => bw * bh,
            "PF_B8G8R8A8" => w * h * 4,
            _ => -1
        };
    }

    private static byte[] DecodeToBgra32(string format, byte[] mip0, int w, int h)
    {
        byte[] bgra;
        switch (format)
        {
            case "PF_DXT1":
                Bc1.Decompress(mip0, w, h, out bgra);
                return bgra;
            case "PF_DXT5":
                Bc3.Decompress(mip0, w, h, out bgra);
                return bgra;
            case "PF_BC7":
                Bc7.Decompress(mip0, w, h, out bgra);
                return bgra;
            case "PF_B8G8R8A8":
                return mip0;
            default:
                throw new NotSupportedException($"Unsupported pixel format: {format}");
        }
    }
}
