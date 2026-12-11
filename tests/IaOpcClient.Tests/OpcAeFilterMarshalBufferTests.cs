using System.Runtime.InteropServices;
using IaOpcClient.WorkerClassic.Com;
using Xunit;

namespace IaOpcClient.Tests;

public sealed class OpcAeFilterMarshalBufferTests
{
    [Fact]
    public void Create_WithNullOrEmptyFilters_ProvidesNonNullNativePointersAndZeroCounts()
    {
        using var buffer = OpcAeFilterMarshalBuffer.Create(
            categories: null,
            areas: [],
            sources: ["", "   "]);

        Assert.Equal(0, buffer.NumCategories);
        Assert.Equal(0, buffer.NumAreas);
        Assert.Equal(0, buffer.NumSources);

        // Critical for MIDL [ref] pointers in IOPCEventSubscriptionMgt::SetFilter (avoids 0x800706F4)
        Assert.NotEqual(IntPtr.Zero, buffer.CategoriesPtr);
        Assert.NotEqual(IntPtr.Zero, buffer.AreaListPtr);
        Assert.NotEqual(IntPtr.Zero, buffer.SourceListPtr);

        // Dummy slots are safely initialized
        Assert.Equal(0, Marshal.ReadInt32(buffer.CategoriesPtr));
        var dummyAreaPtr = Marshal.ReadIntPtr(buffer.AreaListPtr);
        Assert.NotEqual(IntPtr.Zero, dummyAreaPtr);
        Assert.Equal(string.Empty, Marshal.PtrToStringUni(dummyAreaPtr));

        var dummySourcePtr = Marshal.ReadIntPtr(buffer.SourceListPtr);
        Assert.NotEqual(IntPtr.Zero, dummySourcePtr);
        Assert.Equal(string.Empty, Marshal.PtrToStringUni(dummySourcePtr));
    }

    [Fact]
    public void Create_WithPopulatedFilters_MarshalsNativeArraysAndDeduplicatesStrings()
    {
        using var buffer = OpcAeFilterMarshalBuffer.Create(
            categories: [101, 202, 303],
            areas: ["  Boiler ", "Turbine", "Boiler", ""],
            sources: ["Pump.A", "Valve.B"]);

        Assert.Equal(3, buffer.NumCategories);
        Assert.Equal(2, buffer.NumAreas);
        Assert.Equal(2, buffer.NumSources);

        Assert.Equal(101, Marshal.ReadInt32(buffer.CategoriesPtr, 0 * sizeof(int)));
        Assert.Equal(202, Marshal.ReadInt32(buffer.CategoriesPtr, 1 * sizeof(int)));
        Assert.Equal(303, Marshal.ReadInt32(buffer.CategoriesPtr, 2 * sizeof(int)));

        var area0 = Marshal.PtrToStringUni(Marshal.ReadIntPtr(buffer.AreaListPtr, 0 * IntPtr.Size));
        var area1 = Marshal.PtrToStringUni(Marshal.ReadIntPtr(buffer.AreaListPtr, 1 * IntPtr.Size));
        Assert.Equal("Boiler", area0);
        Assert.Equal("Turbine", area1);

        var source0 = Marshal.PtrToStringUni(Marshal.ReadIntPtr(buffer.SourceListPtr, 0 * IntPtr.Size));
        var source1 = Marshal.PtrToStringUni(Marshal.ReadIntPtr(buffer.SourceListPtr, 1 * IntPtr.Size));
        Assert.Equal("Pump.A", source0);
        Assert.Equal("Valve.B", source1);
    }

    [Fact]
    public void Dispose_ClearsPointersAndIsIdempotent()
    {
        var buffer = OpcAeFilterMarshalBuffer.Create([1], ["Area1"], ["Source1"]);

        Assert.NotEqual(IntPtr.Zero, buffer.CategoriesPtr);
        Assert.NotEqual(IntPtr.Zero, buffer.AreaListPtr);
        Assert.NotEqual(IntPtr.Zero, buffer.SourceListPtr);

        buffer.Dispose();
        Assert.Equal(IntPtr.Zero, buffer.CategoriesPtr);
        Assert.Equal(IntPtr.Zero, buffer.AreaListPtr);
        Assert.Equal(IntPtr.Zero, buffer.SourceListPtr);

        // Second dispose must not throw or double-free
        buffer.Dispose();
    }
}
