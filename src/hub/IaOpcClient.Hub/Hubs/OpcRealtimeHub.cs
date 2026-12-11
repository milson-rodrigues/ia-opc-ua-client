using Microsoft.AspNetCore.SignalR;

namespace IaOpcClient.Hub.Hubs;

public sealed class OpcRealtimeHub : Microsoft.AspNetCore.SignalR.Hub
{
    public const string Route = "/hubs/opc";

    public const string TagValuesUpdatedEvent = "TagValuesUpdated";
    public const string AlarmEventsReceivedEvent = "AlarmEventsReceived";
    public const string SessionStateChangedEvent = "SessionStateChanged";
    public const string LogEntryEvent = "LogEntry";

    public Task JoinSession(string sessionId)
    {
        if (string.IsNullOrWhiteSpace(sessionId))
        {
            return Task.CompletedTask;
        }

        return Groups.AddToGroupAsync(Context.ConnectionId, GetSessionGroup(sessionId));
    }

    public Task LeaveSession(string sessionId)
    {
        if (string.IsNullOrWhiteSpace(sessionId))
        {
            return Task.CompletedTask;
        }

        return Groups.RemoveFromGroupAsync(Context.ConnectionId, GetSessionGroup(sessionId));
    }

    public static string GetSessionGroup(string sessionId) => $"session:{sessionId}";
}
