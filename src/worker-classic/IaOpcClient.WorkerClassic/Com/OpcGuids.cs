namespace IaOpcClient.WorkerClassic.Com;

internal static class OpcGuids
{
    // Standard COM
    public static readonly Guid IidIUnknown = new("00000000-0000-0000-C000-000000000046");
    public static readonly Guid IidIConnectionPointContainer = new("B196B284-BAB4-101A-B69C-00AA00341D07");
    public static readonly Guid IidIConnectionPoint = new("B196B286-BAB4-101A-B69C-00AA00341D07");
    public static readonly Guid IidIEnumGuid = new("0002E000-0000-0000-C000-000000000046");
    public static readonly Guid IidIEnumString = new("00000101-0000-0000-C000-000000000046");

    // OPCEnum CLSID (OPC Foundation OPC-Classic-CoreComponents)
    public static readonly Guid ClsidOpcServerList = new("13486D51-4821-11D2-A494-3CB306C10000");

    // CATIDs (OPC Foundation OPC-Classic-CoreComponents)
    public static readonly Guid CatidOpcDaServer10 = new("63D5F430-CFE4-11D1-B2C8-0060083BA1FB");
    public static readonly Guid CatidOpcDaServer20 = new("63D5F432-CFE4-11D1-B2C8-0060083BA1FB");
    public static readonly Guid CatidOpcDaServer30 = new("CC603642-66D7-48F1-B69A-B625E73652D7");
    public static readonly Guid CatidOpcEventServer = new("58E13251-AC87-11D1-84D5-00608CB8A7E9");

    // IIDs (opccomn_ps.dll)
    public static readonly Guid IidOpcShutdown = new("F31DFDE1-07B6-11D2-B2D8-0060083BA1FB");
    public static readonly Guid IidOpcCommon = new("F31DFDE2-07B6-11D2-B2D8-0060083BA1FB");
    public static readonly Guid IidOpcServerList = new("13486D50-4821-11D2-A494-3CB306C10000");
    public static readonly Guid IidOpcEnumGuid = new("55C382C8-21C7-4E88-96C1-BECFB1E3F483");
    public static readonly Guid IidOpcServerList2 = new("9DD0B56C-AD9E-43EE-8305-487F3188BF7A");

    // IIDs (opcproxy.dll)
    public static readonly Guid IidOpcServer = new("39C13A4D-011E-11D0-9675-0020AFD8ADB3");
    public static readonly Guid IidOpcBrowseServerAddressSpace = new("39C13A4F-011E-11D0-9675-0020AFD8ADB3");
    public static readonly Guid IidOpcGroupStateMgt = new("39C13A50-011E-11D0-9675-0020AFD8ADB3");
    public static readonly Guid IidOpcSyncIo = new("39C13A52-011E-11D0-9675-0020AFD8ADB3");
    public static readonly Guid IidOpcItemMgt = new("39C13A54-011E-11D0-9675-0020AFD8ADB3");
    public static readonly Guid IidOpcDataCallback = new("39C13A70-011E-11D0-9675-0020AFD8ADB3");
    public static readonly Guid IidOpcAsyncIo2 = new("39C13A71-011E-11D0-9675-0020AFD8ADB3");
    public static readonly Guid IidOpcItemProperties = new("39C13A72-011E-11D0-9675-0020AFD8ADB3");
    public static readonly Guid IidOpcBrowse = new("39227004-A18F-4B57-8B0A-5235670F4468");
    public static readonly Guid IidOpcItemIo = new("85C0B427-2893-4CBC-BD78-E5FC5146F08F");

    // IIDs (opc_aeps.dll)
    public static readonly Guid IidOpcEventServer = new("65168851-5783-11D1-84A0-00608CB8A7E9");
    public static readonly Guid IidOpcEventSubscriptionMgt = new("65168855-5783-11D1-84A0-00608CB8A7E9");
    public static readonly Guid IidOpcEventAreaBrowser = new("65168857-5783-11D1-84A0-00608CB8A7E9");
    public static readonly Guid IidOpcEventSink = new("6516885F-5783-11D1-84A0-00608CB8A7E9");
}
