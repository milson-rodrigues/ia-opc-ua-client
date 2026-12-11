using System.Runtime.InteropServices;

namespace IaOpcClient.WorkerClassic.Com;

/// <summary>
/// Marshals native [in, size_is(dwNum)] pointer parameters for IOPCEventSubscriptionMgt::SetFilter.
/// In OPC A&amp;E MIDL (opcae_com.idl), pdwEventCategories, pszAreaList and pszSourceList are [ref]
/// pointers: passing NULL (IntPtr.Zero) when dwNum == 0 causes opc_aeps.dll to fail with
/// RPC_X_NULL_REF_POINTER (0x800706F4). This buffer always provides valid non-null native pointers
/// (even when count is 0) and releases all CoTaskMem allocations deterministically.
/// </summary>
internal sealed class OpcAeFilterMarshalBuffer : IDisposable
{
    private readonly List<IntPtr> _stringAllocations;
    private IntPtr _categoriesPtr;
    private IntPtr _areaListPtr;
    private IntPtr _sourceListPtr;
    private bool _disposed;

    private OpcAeFilterMarshalBuffer(
        int numCategories,
        IntPtr categoriesPtr,
        int numAreas,
        IntPtr areaListPtr,
        int numSources,
        IntPtr sourceListPtr,
        List<IntPtr> stringAllocations)
    {
        NumCategories = numCategories;
        _categoriesPtr = categoriesPtr;
        NumAreas = numAreas;
        _areaListPtr = areaListPtr;
        NumSources = numSources;
        _sourceListPtr = sourceListPtr;
        _stringAllocations = stringAllocations;
    }

    public int NumCategories { get; }
    public IntPtr CategoriesPtr => _categoriesPtr;
    public int NumAreas { get; }
    public IntPtr AreaListPtr => _areaListPtr;
    public int NumSources { get; }
    public IntPtr SourceListPtr => _sourceListPtr;

    public static OpcAeFilterMarshalBuffer Create(
        IReadOnlyList<int>? categories,
        IReadOnlyList<string>? areas,
        IReadOnlyList<string>? sources)
    {
        var normalizedCategories = categories is { Count: > 0 } ? categories : [];
        var normalizedAreas = NormalizeStrings(areas);
        var normalizedSources = NormalizeStrings(sources);

        var stringAllocations = new List<IntPtr>(normalizedAreas.Length + normalizedSources.Length + 2);
        var categoriesPtr = IntPtr.Zero;
        var areaListPtr = IntPtr.Zero;
        var sourceListPtr = IntPtr.Zero;

        try
        {
            categoriesPtr = AllocIntArray(normalizedCategories);
            areaListPtr = AllocStringPointerArray(normalizedAreas, stringAllocations);
            sourceListPtr = AllocStringPointerArray(normalizedSources, stringAllocations);

            return new OpcAeFilterMarshalBuffer(
                normalizedCategories.Count,
                categoriesPtr,
                normalizedAreas.Length,
                areaListPtr,
                normalizedSources.Length,
                sourceListPtr,
                stringAllocations);
        }
        catch
        {
            FreeAll(categoriesPtr, areaListPtr, sourceListPtr, stringAllocations);
            throw;
        }
    }

    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        FreeAll(_categoriesPtr, _areaListPtr, _sourceListPtr, _stringAllocations);
        _categoriesPtr = IntPtr.Zero;
        _areaListPtr = IntPtr.Zero;
        _sourceListPtr = IntPtr.Zero;
        _stringAllocations.Clear();
    }

    private static string[] NormalizeStrings(IReadOnlyList<string>? items)
    {
        if (items is null || items.Count == 0)
        {
            return [];
        }

        var list = new List<string>(items.Count);
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var item in items)
        {
            if (string.IsNullOrWhiteSpace(item))
            {
                continue;
            }

            var trimmed = item.Trim();
            if (seen.Add(trimmed))
            {
                list.Add(trimmed);
            }
        }

        return [.. list];
    }

    private static IntPtr AllocIntArray(IReadOnlyList<int> values)
    {
        var allocCount = Math.Max(1, values.Count);
        var ptr = Marshal.AllocCoTaskMem(checked(allocCount * sizeof(int)));
        if (values.Count == 0)
        {
            Marshal.WriteInt32(ptr, 0);
            return ptr;
        }

        for (var i = 0; i < values.Count; i++)
        {
            Marshal.WriteInt32(ptr, i * sizeof(int), values[i]);
        }

        return ptr;
    }

    private static IntPtr AllocStringPointerArray(string[] values, List<IntPtr> stringAllocations)
    {
        var allocCount = Math.Max(1, values.Length);
        var arrayPtr = Marshal.AllocCoTaskMem(checked(allocCount * IntPtr.Size));
        var startIndex = stringAllocations.Count;

        try
        {
            if (values.Length == 0)
            {
                var dummyStr = Marshal.StringToCoTaskMemUni(string.Empty);
                stringAllocations.Add(dummyStr);
                Marshal.WriteIntPtr(arrayPtr, 0, dummyStr);
                return arrayPtr;
            }

            for (var i = 0; i < values.Length; i++)
            {
                var strPtr = Marshal.StringToCoTaskMemUni(values[i]);
                stringAllocations.Add(strPtr);
                Marshal.WriteIntPtr(arrayPtr, i * IntPtr.Size, strPtr);
            }

            return arrayPtr;
        }
        catch
        {
            for (var i = stringAllocations.Count - 1; i >= startIndex; i--)
            {
                var strPtr = stringAllocations[i];
                if (strPtr != IntPtr.Zero)
                {
                    Marshal.FreeCoTaskMem(strPtr);
                }

                stringAllocations.RemoveAt(i);
            }

            Marshal.FreeCoTaskMem(arrayPtr);
            throw;
        }
    }

    private static void FreeAll(
        IntPtr categoriesPtr,
        IntPtr areaListPtr,
        IntPtr sourceListPtr,
        List<IntPtr> stringAllocations)
    {
        foreach (var strPtr in stringAllocations)
        {
            if (strPtr != IntPtr.Zero)
            {
                Marshal.FreeCoTaskMem(strPtr);
            }
        }

        if (sourceListPtr != IntPtr.Zero)
        {
            Marshal.FreeCoTaskMem(sourceListPtr);
        }

        if (areaListPtr != IntPtr.Zero)
        {
            Marshal.FreeCoTaskMem(areaListPtr);
        }

        if (categoriesPtr != IntPtr.Zero)
        {
            Marshal.FreeCoTaskMem(categoriesPtr);
        }
    }
}
