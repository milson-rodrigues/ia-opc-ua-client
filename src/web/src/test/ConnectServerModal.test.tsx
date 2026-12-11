import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectServerModal } from '../components/ConnectServerModal';
import type {
  DiscoveredServer,
  ServerConnectionRequest,
  ServerSession,
  SystemInfo,
} from '../types/hub';

function makeSystemInfo(): SystemInfo {
  return {
    appName: 'IA OPC Client v2',
    version: '2.0.0',
    os: 'Windows',
    osDescription: 'Microsoft Windows 11',
    architecture: 'X64',
    runtimeIdentifier: 'win-x64',
    protocols: {
      opcUa: { supported: true, reason: null },
      opcDa: { supported: true, reason: null },
      opcAe: { supported: true, reason: null },
    },
    workerClassic: { available: true, status: 'running' },
    dataDirectory: 'C:/Portable/data',
    startedAtUtc: '2026-12-11T00:00:00Z',
  };
}

function makeDiscoveredUaServer(
  endpoints: DiscoveredServer['endpoints'],
): DiscoveredServer {
  return {
    id: 'ua-test-server',
    protocol: 'opcUa',
    name: 'Prosys Simulation',
    host: '10.40.50.60',
    endpointOrProgId:
      endpoints[0]?.endpointUrl ??
      'opc.tcp://10.40.50.60:53530/OPCUA/SimulationServer',
    clsid: null,
    applicationUri: 'urn:prosys:sim',
    opcSpecifications: ['OPC UA 1.05'],
    endpoints,
    requiresCredentialsHint: false,
    description: 'Simulador UA',
  };
}

function makeConnectedSession(req: ServerConnectionRequest): ServerSession {
  return {
    sessionId: 'sess-ua-1',
    displayName: req.displayName ?? 'Prosys Simulation',
    protocol: req.protocol,
    host: req.host,
    endpointOrProgId: req.endpointOrProgId,
    state: 'connected',
    connectedAtUtc: '2026-12-11T00:01:00Z',
    lastError: null,
    diagnosticHint: null,
    securitySummary: `${req.securityMode ?? 'none'} / ${req.securityPolicy ?? 'None'}`,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ConnectServerModal — Consistência entre Modo de Segurança UA e Política de Segurança UA', () => {
  it('forces Policy = None and syncs discovered endpoint when Mode is changed to None', async () => {
    const user = userEvent.setup();
    const server = makeDiscoveredUaServer([
      {
        endpointUrl: 'opc.tcp://10.40.50.60:53530/OPCUA/NoneEndpoint',
        securityMode: 'none',
        securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#None',
        securityPolicyName: 'None',
        userTokenTypes: ['anonymous', 'userName'],
        securityLevel: 0,
      },
      {
        endpointUrl: 'opc.tcp://10.40.50.60:53530/OPCUA/SecureEndpoint',
        securityMode: 'signAndEncrypt',
        securityPolicyUri:
          'http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256',
        securityPolicyName: 'Basic256Sha256',
        userTokenTypes: ['anonymous', 'userName'],
        securityLevel: 2,
      },
    ]);

    render(
      <ConnectServerModal
        open
        server={server}
        systemInfo={makeSystemInfo()}
        onClose={vi.fn()}
        onConnected={vi.fn()}
      />,
    );

    const endpointSelect = screen.getByLabelText(
      /Endpoint & Política descobertos pelo servidor/i,
    ) as HTMLSelectElement;
    const endpointInput = screen.getByLabelText(
      /Endpoint URL \(opc\.tcp:\/\/\)/i,
    ) as HTMLInputElement;
    const modeSelect = screen.getByLabelText(
      /Modo de Segurança UA/i,
    ) as HTMLSelectElement;
    const policySelect = screen.getByLabelText(
      /Política de Segurança UA/i,
    ) as HTMLSelectElement;

    // Starts on highest security discovered endpoint
    expect(modeSelect.value).toBe('signAndEncrypt');
    expect(policySelect.value).toBe('Basic256Sha256');
    expect(endpointSelect.value).toBe('1');
    expect(endpointInput.value).toBe(
      'opc.tcp://10.40.50.60:53530/OPCUA/SecureEndpoint',
    );

    // Changing Mode to None must force Policy = None and sync discovered endpoint + URL
    await user.selectOptions(modeSelect, 'none');

    expect(modeSelect.value).toBe('none');
    expect(policySelect.value).toBe('None');
    expect(endpointSelect.value).toBe('0');
    expect(endpointInput.value).toBe(
      'opc.tcp://10.40.50.60:53530/OPCUA/NoneEndpoint',
    );
  });

  it('switches Mode from None to SignAndEncrypt when selecting Basic256Sha256 and never submits None + Basic256Sha256', async () => {
    const user = userEvent.setup();
    let capturedBody: ServerConnectionRequest | null = null;

    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        capturedBody = JSON.parse(
          String(init?.body ?? '{}'),
        ) as ServerConnectionRequest;
        return new Response(
          JSON.stringify(makeConnectedSession(capturedBody)),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      },
    );
    vi.stubGlobal('fetch', fetchMock);

    const onConnected = vi.fn();
    const server = makeDiscoveredUaServer([
      {
        endpointUrl: 'opc.tcp://10.40.50.60:53530/OPCUA/NoneEndpoint',
        securityMode: 'none',
        securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#None',
        securityPolicyName: 'None',
        userTokenTypes: ['anonymous', 'userName'],
        securityLevel: 0,
      },
      {
        endpointUrl: 'opc.tcp://10.40.50.60:53530/OPCUA/SecureEndpoint',
        securityMode: 'signAndEncrypt',
        securityPolicyUri:
          'http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256',
        securityPolicyName: 'Basic256Sha256',
        userTokenTypes: ['anonymous', 'userName'],
        securityLevel: 2,
      },
    ]);

    render(
      <ConnectServerModal
        open
        server={server}
        systemInfo={makeSystemInfo()}
        onClose={vi.fn()}
        onConnected={onConnected}
      />,
    );

    const endpointSelect = screen.getByLabelText(
      /Endpoint & Política descobertos pelo servidor/i,
    ) as HTMLSelectElement;
    const endpointInput = screen.getByLabelText(
      /Endpoint URL \(opc\.tcp:\/\/\)/i,
    ) as HTMLInputElement;
    const modeSelect = screen.getByLabelText(
      /Modo de Segurança UA/i,
    ) as HTMLSelectElement;
    const policySelect = screen.getByLabelText(
      /Política de Segurança UA/i,
    ) as HTMLSelectElement;

    // Move to Mode = None first
    await user.selectOptions(modeSelect, 'none');
    expect(modeSelect.value).toBe('none');
    expect(policySelect.value).toBe('None');

    // Selecting Basic256Sha256 while Mode = None must switch Mode to SignAndEncrypt
    await user.selectOptions(policySelect, 'Basic256Sha256');

    expect(policySelect.value).toBe('Basic256Sha256');
    expect(modeSelect.value).toBe('signAndEncrypt');
    expect(endpointSelect.value).toBe('1');
    expect(endpointInput.value).toBe(
      'opc.tcp://10.40.50.60:53530/OPCUA/SecureEndpoint',
    );

    await user.click(
      screen.getByRole('button', { name: /Conectar servidor/i }),
    );

    await waitFor(() => {
      expect(onConnected).toHaveBeenCalledTimes(1);
    });
    expect(capturedBody).not.toBeNull();
    expect(capturedBody!.securityMode).toBe('signAndEncrypt');
    expect(capturedBody!.securityPolicy).toBe('Basic256Sha256');
  });

  it('switches Mode from None to Sign when selecting an encrypted policy and the server only offers Sign', async () => {
    const user = userEvent.setup();
    const server = makeDiscoveredUaServer([
      {
        endpointUrl: 'opc.tcp://10.40.50.60:4840/None',
        securityMode: 'none',
        securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#None',
        securityPolicyName: 'None',
        userTokenTypes: ['anonymous'],
        securityLevel: 0,
      },
      {
        endpointUrl: 'opc.tcp://10.40.50.60:4840/SignOnly',
        securityMode: 'sign',
        securityPolicyUri:
          'http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256',
        securityPolicyName: 'Basic256Sha256',
        userTokenTypes: ['anonymous'],
        securityLevel: 1,
      },
    ]);

    render(
      <ConnectServerModal
        open
        server={server}
        systemInfo={makeSystemInfo()}
        onClose={vi.fn()}
        onConnected={vi.fn()}
      />,
    );

    const endpointSelect = screen.getByLabelText(
      /Endpoint & Política descobertos pelo servidor/i,
    ) as HTMLSelectElement;
    const endpointInput = screen.getByLabelText(
      /Endpoint URL \(opc\.tcp:\/\/\)/i,
    ) as HTMLInputElement;
    const modeSelect = screen.getByLabelText(
      /Modo de Segurança UA/i,
    ) as HTMLSelectElement;
    const policySelect = screen.getByLabelText(
      /Política de Segurança UA/i,
    ) as HTMLSelectElement;

    // Move to Mode = None
    await user.selectOptions(modeSelect, 'none');
    expect(modeSelect.value).toBe('none');
    expect(policySelect.value).toBe('None');

    // Select Basic256Sha256 -> server only offers Sign, so Mode must become Sign
    await user.selectOptions(policySelect, 'Basic256Sha256');

    expect(modeSelect.value).toBe('sign');
    expect(policySelect.value).toBe('Basic256Sha256');
    expect(endpointSelect.value).toBe('1');
    expect(endpointInput.value).toBe('opc.tcp://10.40.50.60:4840/SignOnly');
  });

  it('switches Policy from None to discovered encrypted policy (or Basic256Sha256 default) when selecting SignAndEncrypt', async () => {
    const user = userEvent.setup();

    // 1) Server with discovered Aes128_Sha256_RsaOaep endpoint
    const server = makeDiscoveredUaServer([
      {
        endpointUrl: 'opc.tcp://10.40.50.60:4840/None',
        securityMode: 'none',
        securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#None',
        securityPolicyName: 'None',
        userTokenTypes: ['anonymous'],
        securityLevel: 0,
      },
      {
        endpointUrl: 'opc.tcp://10.40.50.60:4840/Aes128',
        securityMode: 'signAndEncrypt',
        securityPolicyUri:
          'http://opcfoundation.org/UA/SecurityPolicy#Aes128_Sha256_RsaOaep',
        securityPolicyName: 'Aes128_Sha256_RsaOaep',
        userTokenTypes: ['anonymous'],
        securityLevel: 2,
      },
    ]);

    const { unmount } = render(
      <ConnectServerModal
        open
        server={server}
        systemInfo={makeSystemInfo()}
        onClose={vi.fn()}
        onConnected={vi.fn()}
      />,
    );

    const endpointSelect = screen.getByLabelText(
      /Endpoint & Política descobertos pelo servidor/i,
    ) as HTMLSelectElement;
    const endpointInput = screen.getByLabelText(
      /Endpoint URL \(opc\.tcp:\/\/\)/i,
    ) as HTMLInputElement;
    const modeSelect = screen.getByLabelText(
      /Modo de Segurança UA/i,
    ) as HTMLSelectElement;
    const policySelect = screen.getByLabelText(
      /Política de Segurança UA/i,
    ) as HTMLSelectElement;

    // Selecting Policy = None from SignAndEncrypt must force Mode = None
    await user.selectOptions(policySelect, 'None');
    expect(modeSelect.value).toBe('none');
    expect(policySelect.value).toBe('None');
    expect(endpointSelect.value).toBe('0');
    expect(endpointInput.value).toBe('opc.tcp://10.40.50.60:4840/None');

    // Selecting Mode = SignAndEncrypt from Policy = None must pick discovered Aes128_Sha256_RsaOaep and sync endpoint
    await user.selectOptions(modeSelect, 'signAndEncrypt');
    expect(modeSelect.value).toBe('signAndEncrypt');
    expect(policySelect.value).toBe('Aes128_Sha256_RsaOaep');
    expect(endpointSelect.value).toBe('1');
    expect(endpointInput.value).toBe('opc.tcp://10.40.50.60:4840/Aes128');

    unmount();

    // 2) Manual connection (no discovered endpoints): defaults to Basic256Sha256
    render(
      <ConnectServerModal
        open
        server={null}
        systemInfo={makeSystemInfo()}
        onClose={vi.fn()}
        onConnected={vi.fn()}
      />,
    );

    const manualModeSelect = screen.getByLabelText(
      /Modo de Segurança UA/i,
    ) as HTMLSelectElement;
    const manualPolicySelect = screen.getByLabelText(
      /Política de Segurança UA/i,
    ) as HTMLSelectElement;

    expect(manualModeSelect.value).toBe('none');
    expect(manualPolicySelect.value).toBe('None');

    await user.selectOptions(manualModeSelect, 'signAndEncrypt');
    expect(manualModeSelect.value).toBe('signAndEncrypt');
    expect(manualPolicySelect.value).toBe('Basic256Sha256');
  });

  it('sets discovered endpoint dropdown to -1 (Personalizado (manual)) on unmatched manual security selection and allows re-selecting the previous endpoint', async () => {
    const user = userEvent.setup();
    const server = makeDiscoveredUaServer([
      {
        endpointUrl: 'opc.tcp://10.40.50.60:53530/OPCUA/NoneEndpoint',
        securityMode: 'none',
        securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#None',
        securityPolicyName: 'None',
        userTokenTypes: ['anonymous'],
        securityLevel: 0,
      },
      {
        endpointUrl: 'opc.tcp://10.40.50.60:53530/OPCUA/SecureEndpoint',
        securityMode: 'signAndEncrypt',
        securityPolicyUri:
          'http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256',
        securityPolicyName: 'Basic256Sha256',
        userTokenTypes: ['anonymous', 'userName'],
        securityLevel: 2,
      },
    ]);

    render(
      <ConnectServerModal
        open
        server={server}
        systemInfo={makeSystemInfo()}
        onClose={vi.fn()}
        onConnected={vi.fn()}
      />,
    );

    const endpointSelect = screen.getByLabelText(
      /Endpoint & Política descobertos pelo servidor/i,
    ) as HTMLSelectElement;
    const modeSelect = screen.getByLabelText(
      /Modo de Segurança UA/i,
    ) as HTMLSelectElement;
    const policySelect = screen.getByLabelText(
      /Política de Segurança UA/i,
    ) as HTMLSelectElement;

    // Starts on index 1 (SignAndEncrypt · Basic256Sha256)
    expect(endpointSelect.value).toBe('1');

    // Change policy to one not present in discoveredEndpoints
    await user.selectOptions(policySelect, 'Aes256_Sha256_RsaPss');

    expect(modeSelect.value).toBe('signAndEncrypt');
    expect(policySelect.value).toBe('Aes256_Sha256_RsaPss');
    expect(endpointSelect.value).toBe('-1');
    expect(
      endpointSelect.options[endpointSelect.selectedIndex].textContent,
    ).toBe('Personalizado (manual)');
    expect(endpointSelect.options[endpointSelect.selectedIndex].disabled).toBe(
      true,
    );

    // Re-selecting the previous discovered endpoint (index 1) must fire onChange and restore its security pair
    await user.selectOptions(endpointSelect, '1');

    expect(endpointSelect.value).toBe('1');
    expect(modeSelect.value).toBe('signAndEncrypt');
    expect(policySelect.value).toBe('Basic256Sha256');
  });
});
