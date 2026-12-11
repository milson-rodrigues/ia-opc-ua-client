using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

namespace IaOpcClient.WorkerClassic.Com;

internal enum OpcNamespaceType
{
    Hierarchical = 1,
    Flat = 2
}

internal enum OpcBrowseDirection
{
    Up = 1,
    Down = 2,
    To = 3
}

internal enum OpcBrowseType
{
    Branch = 1,
    Leaf = 2,
    Flat = 3
}

internal enum OpcDataSource
{
    Cache = 1,
    Device = 2
}

internal enum OpcAeBrowseDirection
{
    Up = 1,
    Down = 2,
    To = 3
}

internal enum OpcAeBrowseType
{
    Area = 1,
    Source = 2
}

internal static class OpcAeConstants
{
    public const int SimpleEvent = 0x0001;
    public const int TrackingEvent = 0x0002;
    public const int ConditionEvent = 0x0004;
    public const int AllEvents = SimpleEvent | TrackingEvent | ConditionEvent;

    public const ushort ConditionEnabled = 0x0001;
    public const ushort ConditionActive = 0x0002;
    public const ushort ConditionAcked = 0x0004;
}

internal static class OpcDaQualityConstants
{
    public const ushort QualityMask = 0x00C0;
    public const ushort QualityGood = 0x00C0;
    public const ushort QualityUncertain = 0x0040;
    public const ushort QualityBad = 0x0000;
}

[StructLayout(LayoutKind.Sequential)]
internal struct OPCSERVERSTATUS
{
    public FILETIME ftStartTime;
    public FILETIME ftCurrentTime;
    public FILETIME ftLastUpdateTime;
    public int dwServerState;
    public int dwGroupCount;
    public int dwBandWidth;
    public ushort wMajorVersion;
    public ushort wMinorVersion;
    public ushort wBuildNumber;
    public ushort wReserved;
    public IntPtr szVendorInfo;
}

[StructLayout(LayoutKind.Sequential)]
internal struct OPCEVENTSERVERSTATUS
{
    public FILETIME ftStartTime;
    public FILETIME ftCurrentTime;
    public FILETIME ftLastUpdateTime;
    public int dwServerState;
    public ushort wMajorVersion;
    public ushort wMinorVersion;
    public ushort wBuildNumber;
    public ushort wReserved;
    public IntPtr szVendorInfo;
}

[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
internal struct OPCITEMDEF
{
    [MarshalAs(UnmanagedType.LPWStr)]
    public string szAccessPath;

    [MarshalAs(UnmanagedType.LPWStr)]
    public string szItemID;

    [MarshalAs(UnmanagedType.Bool)]
    public bool bActive;

    public int hClient;
    public int dwBlobSize;
    public IntPtr pBlob;
    public short vtRequestedDataType;
    public short wReserved;
}

[StructLayout(LayoutKind.Sequential)]
internal struct OPCITEMRESULT
{
    public int hServer;
    public short vtCanonicalDataType;
    public short wReserved;
    public int dwAccessRights;
    public int dwBlobSize;
    public IntPtr pBlob;
}

/// <summary>
/// Fixed 16-byte header of native OPCITEMSTATE before the 8-byte-aligned VARIANT field.
/// Native total size is 32 bytes on x86 (16 + 16) and 40 bytes on x64 (16 + 24).
/// </summary>
[StructLayout(LayoutKind.Sequential)]
internal struct OPCITEMSTATE_HEADER
{
    public int hClient;
    public FILETIME ftTimeStamp;
    public ushort wQuality;
    public ushort wReserved;

    public static int NativeStructSize => 16 + (IntPtr.Size == 8 ? 24 : 16);
    public const int VariantOffset = 16;
}

[StructLayout(LayoutKind.Sequential)]
internal struct ONEVENTSTRUCT
{
    public ushort wChangeMask;
    public ushort wNewState;
    public IntPtr szSource;
    public FILETIME ftTime;
    public IntPtr szMessage;
    public int dwEventType;
    public int dwEventCategory;
    public int dwSeverity;
    public IntPtr szConditionName;
    public IntPtr szSubconditionName;
    public ushort wQuality;
    public ushort wReserved;
    public int bAckRequired;
    public FILETIME ftActiveTime;
    public int dwCookie;
    public int dwNumEventAttrs;
    public IntPtr pEventAttributes;
    public IntPtr szActorID;
}

// ============================================================================
// Standard COM enumerators
// ============================================================================

[ComImport]
[Guid("0002E000-0000-0000-C000-000000000046")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IEnumGUID
{
    [PreserveSig]
    int Next(
        [In] int celt,
        [Out, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] Guid[] rgelt,
        out int pceltFetched);

    [PreserveSig]
    int Skip([In] int celt);

    [PreserveSig]
    int Reset();

    [PreserveSig]
    int Clone(out IEnumGUID ppenum);
}

[ComImport]
[Guid("00000101-0000-0000-C000-000000000046")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IOpcEnumString
{
    [PreserveSig]
    int Next(
        [In] int celt,
        [Out, MarshalAs(UnmanagedType.LPArray, ArraySubType = UnmanagedType.LPWStr, SizeParamIndex = 0)] string[] rgelt,
        out int pceltFetched);

    [PreserveSig]
    int Skip([In] int celt);

    [PreserveSig]
    int Reset();

    [PreserveSig]
    int Clone(out IOpcEnumString ppenum);
}

// ============================================================================
// opccomn_ps.dll — OPCEnum & Common interfaces
// ============================================================================

[ComImport]
[Guid("55C382C8-21C7-4E88-96C1-BECFB1E3F483")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IOPCEnumGUID
{
    [PreserveSig]
    int Next(
        [In] int celt,
        [Out, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] Guid[] rgelt,
        out int pceltFetched);

    [PreserveSig]
    int Skip([In] int celt);

    [PreserveSig]
    int Reset();

    [PreserveSig]
    int Clone(out IOPCEnumGUID ppenum);
}

[ComImport]
[Guid("F31DFDE2-07B6-11D2-B2D8-0060083BA1FB")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IOPCCommon
{
    void SetLocaleID([In] int dwLcid);
    void GetLocaleID(out int pdwLcid);
    void QueryAvailableLocaleIDs(out int pdwCount, out IntPtr pdwLcid);
    void GetErrorString([In] int dwError, [MarshalAs(UnmanagedType.LPWStr)] out string ppString);
    void SetClientName([In, MarshalAs(UnmanagedType.LPWStr)] string szName);
}

[ComImport]
[Guid("13486D50-4821-11D2-A494-3CB306C10000")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IOPCServerList
{
    void EnumClassesOfCategories(
        [In] int cImplemented,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] Guid[] rgcatidImpl,
        [In] int cRequired,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 2)] Guid[]? rgcatidReq,
        out IEnumGUID ppenumClsid);

    void GetClassDetails(
        [In] ref Guid clsid,
        [MarshalAs(UnmanagedType.LPWStr)] out string ppszProgID,
        [MarshalAs(UnmanagedType.LPWStr)] out string ppszUserType);

    void CLSIDFromProgID(
        [In, MarshalAs(UnmanagedType.LPWStr)] string szProgId,
        out Guid clsid);
}

[ComImport]
[Guid("9DD0B56C-AD9E-43EE-8305-487F3188BF7A")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IOPCServerList2
{
    void EnumClassesOfCategories(
        [In] int cImplemented,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] Guid[] rgcatidImpl,
        [In] int cRequired,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 2)] Guid[]? rgcatidReq,
        out IOPCEnumGUID ppenumClsid);

    void GetClassDetails(
        [In] ref Guid clsid,
        [MarshalAs(UnmanagedType.LPWStr)] out string ppszProgID,
        [MarshalAs(UnmanagedType.LPWStr)] out string ppszUserType,
        [MarshalAs(UnmanagedType.LPWStr)] out string ppszVerIndProgID);

    void CLSIDFromProgID(
        [In, MarshalAs(UnmanagedType.LPWStr)] string szProgId,
        out Guid clsid);
}

// ============================================================================
// opcproxy.dll — OPC DA 1.0/2.0/3.0 interfaces
// ============================================================================

[ComImport]
[Guid("39C13A4D-011E-11D0-9675-0020AFD8ADB3")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IOPCServer
{
    void AddGroup(
        [In, MarshalAs(UnmanagedType.LPWStr)] string szName,
        [In, MarshalAs(UnmanagedType.Bool)] bool bActive,
        [In] int dwRequestedUpdateRate,
        [In] int hClientGroup,
        [In] IntPtr pTimeBias,
        [In] IntPtr pPercentDeadband,
        [In] int dwLCID,
        out int phServerGroup,
        out int pRevisedUpdateRate,
        [In] ref Guid riid,
        [MarshalAs(UnmanagedType.IUnknown)] out object ppUnk);

    void GetErrorString(
        [In] int dwError,
        [In] int dwLocale,
        [MarshalAs(UnmanagedType.LPWStr)] out string ppString);

    void GetGroupByName(
        [In, MarshalAs(UnmanagedType.LPWStr)] string szName,
        [In] ref Guid riid,
        [MarshalAs(UnmanagedType.IUnknown)] out object ppUnk);

    void GetStatus(out IntPtr ppServerStatus);

    void RemoveGroup(
        [In] int hServerGroup,
        [In, MarshalAs(UnmanagedType.Bool)] bool bForce);

    void CreateGroupEnumerator(
        [In] int dwScope,
        [In] ref Guid riid,
        [MarshalAs(UnmanagedType.IUnknown)] out object ppUnk);
}

[ComImport]
[Guid("39C13A4F-011E-11D0-9675-0020AFD8ADB3")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IOPCBrowseServerAddressSpace
{
    void QueryOrganization(out OpcNamespaceType pNameSpaceType);

    [PreserveSig]
    int ChangeBrowsePosition(
        [In] OpcBrowseDirection dwBrowseDirection,
        [In, MarshalAs(UnmanagedType.LPWStr)] string szString);

    [PreserveSig]
    int BrowseOPCItemIDs(
        [In] OpcBrowseType dwBrowseFilterType,
        [In, MarshalAs(UnmanagedType.LPWStr)] string szFilterCriteria,
        [In] short vtDataTypeFilter,
        [In] int dwAccessRightsFilter,
        out IOpcEnumString ppIEnumString);

    [PreserveSig]
    int GetItemID(
        [In, MarshalAs(UnmanagedType.LPWStr)] string szItemDataID,
        [MarshalAs(UnmanagedType.LPWStr)] out string szItemID);

    [PreserveSig]
    int BrowseAccessPaths(
        [In, MarshalAs(UnmanagedType.LPWStr)] string szItemID,
        out IOpcEnumString ppIEnumString);
}

[ComImport]
[Guid("39C13A50-011E-11D0-9675-0020AFD8ADB3")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IOPCGroupStateMgt
{
    void GetState(
        out int pUpdateRate,
        [MarshalAs(UnmanagedType.Bool)] out bool pActive,
        [MarshalAs(UnmanagedType.LPWStr)] out string ppName,
        out int pTimeBias,
        out float pPercentDeadband,
        out int pLCID,
        out int phClientGroup,
        out int phServerGroup);

    void SetState(
        [In] IntPtr pRequestedUpdateRate,
        out int pRevisedUpdateRate,
        [In] IntPtr pActive,
        [In] IntPtr pTimeBias,
        [In] IntPtr pPercentDeadband,
        [In] IntPtr pLCID,
        [In] IntPtr phClientGroup);

    void SetName([In, MarshalAs(UnmanagedType.LPWStr)] string szName);

    void CloneGroup(
        [In, MarshalAs(UnmanagedType.LPWStr)] string szName,
        [In] ref Guid riid,
        [MarshalAs(UnmanagedType.IUnknown)] out object ppUnk);
}

[ComImport]
[Guid("39C13A54-011E-11D0-9675-0020AFD8ADB3")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IOPCItemMgt
{
    [PreserveSig]
    int AddItems(
        [In] int dwCount,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] OPCITEMDEF[] pItemArray,
        out IntPtr ppAddResults,
        out IntPtr ppErrors);

    [PreserveSig]
    int ValidateItems(
        [In] int dwCount,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] OPCITEMDEF[] pItemArray,
        [In, MarshalAs(UnmanagedType.Bool)] bool bBlobUpdate,
        out IntPtr ppValidationResults,
        out IntPtr ppErrors);

    [PreserveSig]
    int RemoveItems(
        [In] int dwCount,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] int[] phServer,
        out IntPtr ppErrors);

    [PreserveSig]
    int SetActiveState(
        [In] int dwCount,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] int[] phServer,
        [In, MarshalAs(UnmanagedType.Bool)] bool bActive,
        out IntPtr ppErrors);

    [PreserveSig]
    int SetClientHandles(
        [In] int dwCount,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] int[] phServer,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] int[] phClient,
        out IntPtr ppErrors);

    [PreserveSig]
    int SetDatatypes(
        [In] int dwCount,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] int[] phServer,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] short[] pRequestedDatatypes,
        out IntPtr ppErrors);

    void CreateEnumerator(
        [In] ref Guid riid,
        [MarshalAs(UnmanagedType.IUnknown)] out object ppUnk);
}

[ComImport]
[Guid("39C13A52-011E-11D0-9675-0020AFD8ADB3")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IOPCSyncIO
{
    [PreserveSig]
    int Read(
        [In] OpcDataSource dwSource,
        [In] int dwCount,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 1)] int[] phServer,
        out IntPtr ppItemValues,
        out IntPtr ppErrors);

    [PreserveSig]
    int Write(
        [In] int dwCount,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] int[] phServer,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] object[] pItemValues,
        out IntPtr ppErrors);
}

// ============================================================================
// opc_aeps.dll — OPC A&E 1.0/1.10 interfaces
// ============================================================================

[ComImport]
[Guid("65168851-5783-11D1-84A0-00608CB8A7E9")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IOPCEventServer
{
    void GetStatus(out IntPtr ppEventServerStatus);

    void CreateEventSubscription(
        [In, MarshalAs(UnmanagedType.Bool)] bool bActive,
        [In] int dwBufferTime,
        [In] int dwMaxSize,
        [In] int hClientSubscription,
        [In] ref Guid riid,
        [MarshalAs(UnmanagedType.IUnknown)] out object ppUnk,
        out int pdwRevisedBufferTime,
        out int pdwRevisedMaxSize);

    void QueryAvailableFilters(out int pdwFilterMask);

    [PreserveSig]
    int QueryEventCategories(
        [In] int dwEventType,
        out int pdwCount,
        out IntPtr ppdwEventCategories,
        out IntPtr ppszEventCategoryDescs);

    void QueryConditionNames(
        [In] int dwEventCategory,
        out int pdwCount,
        out IntPtr ppszConditionNames);

    void QuerySubConditionNames(
        [In, MarshalAs(UnmanagedType.LPWStr)] string szConditionName,
        out int pdwCount,
        out IntPtr ppszSubConditionNames);

    void QuerySourceConditions(
        [In, MarshalAs(UnmanagedType.LPWStr)] string szSource,
        out int pdwCount,
        out IntPtr ppszConditionNames);

    void QueryEventAttributes(
        [In] int dwEventCategory,
        out int pdwCount,
        out IntPtr ppdwAttrIDs,
        out IntPtr ppszAttrDescs,
        out IntPtr ppvtAttrTypes);

    void TranslateToItemIDs(
        [In, MarshalAs(UnmanagedType.LPWStr)] string szSource,
        [In] int dwEventCategory,
        [In, MarshalAs(UnmanagedType.LPWStr)] string szConditionName,
        [In, MarshalAs(UnmanagedType.LPWStr)] string szSubconditionName,
        [In] int dwCount,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 4)] int[] pdwAssocAttrIDs,
        out IntPtr ppszAttrItemIDs,
        out IntPtr ppszNodeNames,
        out IntPtr ppCLSIDs);

    void GetConditionState(
        [In, MarshalAs(UnmanagedType.LPWStr)] string szSource,
        [In, MarshalAs(UnmanagedType.LPWStr)] string szConditionName,
        [In] int dwNumEventAttrs,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 2)] int[]? pdwAttributeIDs,
        out IntPtr ppConditionState);

    void EnableConditionByArea(
        [In] int dwNumAreas,
        [In, MarshalAs(UnmanagedType.LPArray, ArraySubType = UnmanagedType.LPWStr, SizeParamIndex = 0)] string[] pszAreas);

    void EnableConditionBySource(
        [In] int dwNumSources,
        [In, MarshalAs(UnmanagedType.LPArray, ArraySubType = UnmanagedType.LPWStr, SizeParamIndex = 0)] string[] pszSources);

    void DisableConditionByArea(
        [In] int dwNumAreas,
        [In, MarshalAs(UnmanagedType.LPArray, ArraySubType = UnmanagedType.LPWStr, SizeParamIndex = 0)] string[] pszAreas);

    void DisableConditionBySource(
        [In] int dwNumSources,
        [In, MarshalAs(UnmanagedType.LPArray, ArraySubType = UnmanagedType.LPWStr, SizeParamIndex = 0)] string[] pszSources);

    void AckCondition(
        [In] int dwCount,
        [In, MarshalAs(UnmanagedType.LPWStr)] string szAcknowledgerID,
        [In, MarshalAs(UnmanagedType.LPWStr)] string szComment,
        [In, MarshalAs(UnmanagedType.LPArray, ArraySubType = UnmanagedType.LPWStr, SizeParamIndex = 0)] string[] pszSource,
        [In, MarshalAs(UnmanagedType.LPArray, ArraySubType = UnmanagedType.LPWStr, SizeParamIndex = 0)] string[] pszConditionName,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] FILETIME[] pftActiveTime,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] int[] pdwCookie,
        out IntPtr ppErrors);

    [PreserveSig]
    int CreateAreaBrowser(
        [In] ref Guid riid,
        [MarshalAs(UnmanagedType.IUnknown)] out object? ppUnk);
}

[ComImport]
[Guid("65168857-5783-11D1-84A0-00608CB8A7E9")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IOPCEventAreaBrowser
{
    [PreserveSig]
    int ChangeBrowsePosition(
        [In] OpcAeBrowseDirection dwBrowseDirection,
        [In, MarshalAs(UnmanagedType.LPWStr)] string szString);

    [PreserveSig]
    int BrowseOPCAreas(
        [In] OpcAeBrowseType dwBrowseFilterType,
        [In, MarshalAs(UnmanagedType.LPWStr)] string szFilterCriteria,
        out IOpcEnumString ppIEnumString);

    [PreserveSig]
    int GetQualifiedAreaName(
        [In, MarshalAs(UnmanagedType.LPWStr)] string szAreaName,
        [MarshalAs(UnmanagedType.LPWStr)] out string pszQualifiedAreaName);

    [PreserveSig]
    int GetQualifiedSourceName(
        [In, MarshalAs(UnmanagedType.LPWStr)] string szSourceName,
        [MarshalAs(UnmanagedType.LPWStr)] out string pszQualifiedSourceName);
}

[ComImport]
[Guid("65168855-5783-11D1-84A0-00608CB8A7E9")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IOPCEventSubscriptionMgt
{
    void SetFilter(
        [In] int dwEventType,
        [In] int dwNumCategories,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 1)] int[]? pdwEventCategories,
        [In] int dwLowSeverity,
        [In] int dwHighSeverity,
        [In] int dwNumAreas,
        [In, MarshalAs(UnmanagedType.LPArray, ArraySubType = UnmanagedType.LPWStr, SizeParamIndex = 5)] string[]? pszAreaList,
        [In] int dwNumSources,
        [In, MarshalAs(UnmanagedType.LPArray, ArraySubType = UnmanagedType.LPWStr, SizeParamIndex = 7)] string[]? pszSourceList);

    void GetFilter(
        out int pdwEventType,
        out int pdwNumCategories,
        out IntPtr ppdwEventCategories,
        out int pdwLowSeverity,
        out int pdwHighSeverity,
        out int pdwNumAreas,
        out IntPtr ppszAreaList,
        out int pdwNumSources,
        out IntPtr ppszSourceList);

    void SelectReturnedAttributes(
        [In] int dwEventCategory,
        [In] int dwCount,
        [In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 1)] int[]? dwAttributeIDs);

    void GetReturnedAttributes(
        [In] int dwEventCategory,
        out int pdwCount,
        out IntPtr ppdwAttributeIDs);

    void Refresh([In] int dwConnection);
    void CancelRefresh([In] int dwConnection);

    void GetState(
        [MarshalAs(UnmanagedType.Bool)] out bool pbActive,
        out int pdwBufferTime,
        out int pdwMaxSize,
        out int phClientSubscription);

    void SetState(
        [In] IntPtr pbActive,
        [In] IntPtr pdwBufferTime,
        [In] IntPtr pdwMaxSize,
        [In] int hClientSubscription,
        out int pdwRevisedBufferTime,
        out int pdwRevisedMaxSize);
}

[ComImport]
[Guid("6516885F-5783-11D1-84A0-00608CB8A7E9")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IOPCEventSink
{
    [PreserveSig]
    int OnEvent(
        [In] int hClientSubscription,
        [In, MarshalAs(UnmanagedType.Bool)] bool bRefresh,
        [In, MarshalAs(UnmanagedType.Bool)] bool bLastRefresh,
        [In] int dwCount,
        [In] IntPtr pEvents);
}
