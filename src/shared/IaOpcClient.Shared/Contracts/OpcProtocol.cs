using System.Text.Json.Serialization;

namespace IaOpcClient.Shared.Contracts;

[JsonConverter(typeof(JsonStringEnumConverter<OpcProtocol>))]
public enum OpcProtocol
{
    OpcUa = 0,
    OpcDa = 1,
    OpcAe = 2
}
