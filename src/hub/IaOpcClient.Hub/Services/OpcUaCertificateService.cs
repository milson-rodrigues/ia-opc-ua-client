using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using IaOpcClient.Shared.Contracts;
using IaOpcClient.Shared.Paths;
using Opc.Ua;
using Opc.Ua.Configuration;
using OpcStatusCodes = Opc.Ua.StatusCodes;

namespace IaOpcClient.Hub.Services;

public sealed partial class OpcUaCertificateService : IDisposable
{
    public const int MaxImportSizeBytes = 64 * 1024;
    private const int MaxBase64Length = 96 * 1024;
    private const ushort DefaultRsaKeySize = 2048;

    private readonly PortablePaths _portablePaths;
    private readonly ILogger<OpcUaCertificateService> _logger;
    private readonly ITelemetryContext _telemetry;
    private readonly SemaphoreSlim _syncLock = new(1, 1);

    private ApplicationConfiguration? _configuration;
    private bool _disposed;

    public OpcUaCertificateService(
        PortablePaths portablePaths,
        ILogger<OpcUaCertificateService> logger)
    {
        _portablePaths = portablePaths;
        _logger = logger;
        _telemetry = DefaultTelemetry.Create(_ => { });

        OwnStorePath = Path.Combine(_portablePaths.PkiDirectory, "own");
        TrustedStorePath = Path.Combine(_portablePaths.PkiDirectory, "trusted");
        RejectedStorePath = Path.Combine(_portablePaths.PkiDirectory, "rejected");
        IssuersStorePath = Path.Combine(_portablePaths.PkiDirectory, "issuers");

        EnsureStoreDirectoriesExist();
    }

    public string OwnStorePath { get; }
    public string TrustedStorePath { get; }
    public string RejectedStorePath { get; }
    public string IssuersStorePath { get; }

    internal ITelemetryContext Telemetry => _telemetry;

    public async Task<ApplicationConfiguration> GetOrInitializeConfigurationAsync(
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);

        await _syncLock.WaitAsync(cancellationToken);
        try
        {
            return await EnsureInitializedLockedAsync(cancellationToken);
        }
        finally
        {
            _syncLock.Release();
        }
    }

    public async Task<ApplicationConfiguration> CreateSessionConfigurationAsync(
        bool autoAcceptUntrustedCertificate,
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);

        ApplicationConfiguration baseConfig;
        X509Certificate2? ownCert;

        await _syncLock.WaitAsync(cancellationToken);
        try
        {
            (baseConfig, ownCert) = await EnsureInitializedWithPrivateKeyLockedAsync(cancellationToken);
        }
        finally
        {
            _syncLock.Release();
        }

        var sessionConfig = BuildBaseApplicationConfiguration(autoAcceptUntrustedCertificate);
        if (ownCert is not null)
        {
            sessionConfig.SecurityConfiguration.ApplicationCertificate.Certificate = ownCert;
        }

        await sessionConfig.ValidateAsync(ApplicationType.Client, cancellationToken);
        await sessionConfig.CertificateValidator.UpdateAsync(sessionConfig.SecurityConfiguration, null, cancellationToken);

        sessionConfig.CertificateValidator.CertificateValidation += (sender, args) =>
        {
            if (args.Error.StatusCode == OpcStatusCodes.BadCertificateUntrusted ||
                args.Error.StatusCode == OpcStatusCodes.BadCertificateChainIncomplete)
            {
                if (autoAcceptUntrustedCertificate)
                {
                    args.Accept = true;
                    return;
                }

                if (args.Certificate is not null)
                {
                    _ = SaveRejectedCertificateSafeAsync(args.Certificate);
                }

                args.Accept = false;
            }
        };

        return sessionConfig;
    }

    public async Task<IReadOnlyList<CertificateInfoDto>> ListCertificatesAsync(
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);

        await _syncLock.WaitAsync(cancellationToken);
        try
        {
            var (config, _) = await EnsureInitializedWithPrivateKeyLockedAsync(cancellationToken);
            var results = new List<CertificateInfoDto>();

            using (var ownStore = config.SecurityConfiguration.ApplicationCertificate.OpenStore(_telemetry))
            {
                await AppendStoreCertificatesAsync(ownStore, CertificateStoreKind.Own, results, cancellationToken);
            }

            using (var trustedStore = config.SecurityConfiguration.TrustedPeerCertificates.OpenStore(_telemetry))
            {
                await AppendStoreCertificatesAsync(trustedStore, CertificateStoreKind.Trusted, results, cancellationToken);
            }

            using (var rejectedStore = config.SecurityConfiguration.RejectedCertificateStore.OpenStore(_telemetry))
            {
                await AppendStoreCertificatesAsync(rejectedStore, CertificateStoreKind.Rejected, results, cancellationToken);
            }

            return results;
        }
        finally
        {
            _syncLock.Release();
        }
    }

    public async Task<(byte[] Bytes, string ContentType, string FileName)> ExportOwnPublicCertificateAsync(
        string? format,
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);

        var normalizedFormat = string.IsNullOrWhiteSpace(format)
            ? "der"
            : format.Trim().ToLowerInvariant();

        if (normalizedFormat is not ("der" or "pem"))
        {
            throw new ArgumentException("Formato de exportação inválido. Use 'der' ou 'pem'.", nameof(format));
        }

        await _syncLock.WaitAsync(cancellationToken);
        try
        {
            var (_, ownCert) = await EnsureInitializedWithPrivateKeyLockedAsync(cancellationToken);
            using var publicOnly = X509CertificateLoader.LoadCertificate(ownCert.RawData);

            if (normalizedFormat == "pem")
            {
                var pem = publicOnly.ExportCertificatePem();
                return (Encoding.UTF8.GetBytes(pem), "application/x-pem-file", "ia-opc-client.pem");
            }

            var der = publicOnly.Export(X509ContentType.Cert);
            return (der, "application/pkix-cert", "ia-opc-client.der");
        }
        finally
        {
            _syncLock.Release();
        }
    }

    public async Task<CertificateInfoDto> RegenerateOwnCertificateAsync(
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);

        await _syncLock.WaitAsync(cancellationToken);
        try
        {
            var (_, regenerated) = await CleanOwnStoreAndRegenerateLockedAsync(cancellationToken);
            HubLog.OwnCertificateRegenerated(_logger, regenerated.Thumbprint);
            return MapCertificateInfo(regenerated, CertificateStoreKind.Own);
        }
        finally
        {
            _syncLock.Release();
        }
    }

    public async Task<bool> UpdateTrustAsync(
        TrustCertificateRequest request,
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentNullException.ThrowIfNull(request);

        var thumbprint = ValidateStrictThumbprint(request.Thumbprint);

        await _syncLock.WaitAsync(cancellationToken);
        try
        {
            var config = await EnsureInitializedLockedAsync(cancellationToken);
            var modified = false;

            switch (request.Action)
            {
                case CertificateTrustAction.Trust:
                {
                    using var rejectedStore = config.SecurityConfiguration.RejectedCertificateStore.OpenStore(_telemetry);
                    using var trustedStore = config.SecurityConfiguration.TrustedPeerCertificates.OpenStore(_telemetry);

                    var rejectedMatches = await rejectedStore.FindByThumbprintAsync(thumbprint, cancellationToken);
                    if (rejectedMatches.Count > 0)
                    {
                        foreach (var cert in rejectedMatches)
                        {
                            try
                            {
                                using var publicOnly = X509CertificateLoader.LoadCertificate(cert.RawData);
                                await trustedStore.AddAsync(publicOnly, ct: cancellationToken);
                                await rejectedStore.DeleteAsync(thumbprint, cancellationToken);
                                modified = true;
                            }
                            finally
                            {
                                cert.Dispose();
                            }
                        }
                    }
                    else
                    {
                        var trustedMatches = await trustedStore.FindByThumbprintAsync(thumbprint, cancellationToken);
                        if (trustedMatches.Count > 0)
                        {
                            DisposeAll(trustedMatches);
                            modified = true;
                        }
                    }

                    break;
                }

                case CertificateTrustAction.Reject:
                {
                    using var trustedStore = config.SecurityConfiguration.TrustedPeerCertificates.OpenStore(_telemetry);
                    using var rejectedStore = config.SecurityConfiguration.RejectedCertificateStore.OpenStore(_telemetry);

                    var trustedMatches = await trustedStore.FindByThumbprintAsync(thumbprint, cancellationToken);
                    if (trustedMatches.Count > 0)
                    {
                        foreach (var cert in trustedMatches)
                        {
                            try
                            {
                                using var publicOnly = X509CertificateLoader.LoadCertificate(cert.RawData);
                                await rejectedStore.AddAsync(publicOnly, ct: cancellationToken);
                                await trustedStore.DeleteAsync(thumbprint, cancellationToken);
                                modified = true;
                            }
                            finally
                            {
                                cert.Dispose();
                            }
                        }
                    }
                    else
                    {
                        var rejectedMatches = await rejectedStore.FindByThumbprintAsync(thumbprint, cancellationToken);
                        if (rejectedMatches.Count > 0)
                        {
                            DisposeAll(rejectedMatches);
                            modified = true;
                        }
                    }

                    break;
                }

                case CertificateTrustAction.Delete:
                {
                    using var trustedStore = config.SecurityConfiguration.TrustedPeerCertificates.OpenStore(_telemetry);
                    using var rejectedStore = config.SecurityConfiguration.RejectedCertificateStore.OpenStore(_telemetry);

                    var deletedTrusted = await trustedStore.DeleteAsync(thumbprint, cancellationToken);
                    var deletedRejected = await rejectedStore.DeleteAsync(thumbprint, cancellationToken);
                    modified = deletedTrusted || deletedRejected;
                    break;
                }

                default:
                    throw new ArgumentOutOfRangeException(nameof(request), request.Action, "Ação de confiança inválida.");
            }

            if (modified)
            {
                await config.CertificateValidator.UpdateAsync(config.SecurityConfiguration, null, cancellationToken);
            }

            return modified;
        }
        finally
        {
            _syncLock.Release();
        }
    }

    public async Task<CertificateInfoDto> ImportCertificateAsync(
        string base64,
        string? fileName,
        bool trust,
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);

        if (string.IsNullOrWhiteSpace(base64))
        {
            throw new ArgumentException("Conteúdo base64 do certificado é obrigatório.", nameof(base64));
        }

        if (!string.IsNullOrWhiteSpace(fileName))
        {
            var ext = Path.GetExtension(fileName).Trim().ToLowerInvariant();
            if (ext is ".pfx" or ".p12" or ".key")
            {
                throw new ArgumentException("Arquivos com chave privada (.pfx/.p12/.key) não são permitidos na importação.", nameof(fileName));
            }
        }

        var trimmed = base64.Trim();
        if (trimmed.Length > MaxBase64Length)
        {
            throw new ArgumentException($"Certificado excede o limite máximo permitido de {MaxImportSizeBytes} bytes.", nameof(base64));
        }

        byte[] rawBytes;
        try
        {
            rawBytes = Convert.FromBase64String(trimmed);
        }
        catch (FormatException ex)
        {
            throw new ArgumentException("Conteúdo base64 inválido.", nameof(base64), ex);
        }

        if (rawBytes.Length == 0 || rawBytes.Length > MaxImportSizeBytes)
        {
            throw new ArgumentException($"Tamanho do certificado inválido (máximo {MaxImportSizeBytes} bytes).", nameof(base64));
        }

        X509Certificate2 loaded;
        try
        {
            RejectIfContainsPrivateKeyMaterial(rawBytes);
            loaded = X509CertificateLoader.LoadCertificate(rawBytes);
        }
        catch (CryptographicException ex)
        {
            throw new ArgumentException(
                "Não foi possível carregar o certificado X.509 público. Apenas certificados públicos DER ou PEM são aceitos (PFX/chaves privadas são rejeitados).",
                nameof(base64),
                ex);
        }

        using (loaded)
        {
            if (loaded.HasPrivateKey)
            {
                throw new ArgumentException("Certificados contendo chave privada não são permitidos.", nameof(base64));
            }

            using var publicOnly = X509CertificateLoader.LoadCertificate(loaded.RawData);
            var targetStoreKind = trust ? CertificateStoreKind.Trusted : CertificateStoreKind.Rejected;

            await _syncLock.WaitAsync(cancellationToken);
            try
            {
                var config = await EnsureInitializedLockedAsync(cancellationToken);

                using var targetStore = trust
                    ? config.SecurityConfiguration.TrustedPeerCertificates.OpenStore(_telemetry)
                    : config.SecurityConfiguration.RejectedCertificateStore.OpenStore(_telemetry);

                using var oppositeStore = trust
                    ? config.SecurityConfiguration.RejectedCertificateStore.OpenStore(_telemetry)
                    : config.SecurityConfiguration.TrustedPeerCertificates.OpenStore(_telemetry);

                await oppositeStore.DeleteAsync(publicOnly.Thumbprint, cancellationToken);
                await targetStore.DeleteAsync(publicOnly.Thumbprint, cancellationToken);
                await targetStore.AddAsync(publicOnly, ct: cancellationToken);

                await config.CertificateValidator.UpdateAsync(config.SecurityConfiguration, null, cancellationToken);

                return MapCertificateInfo(publicOnly, targetStoreKind);
            }
            finally
            {
                _syncLock.Release();
            }
        }
    }

    public async Task SaveRejectedCertificateAsync(
        X509Certificate2 certificate,
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentNullException.ThrowIfNull(certificate);

        await _syncLock.WaitAsync(cancellationToken);
        try
        {
            var config = await EnsureInitializedLockedAsync(cancellationToken);

            using var trustedStore = config.SecurityConfiguration.TrustedPeerCertificates.OpenStore(_telemetry);
            var inTrusted = await trustedStore.FindByThumbprintAsync(certificate.Thumbprint, cancellationToken);
            if (inTrusted.Count > 0)
            {
                DisposeAll(inTrusted);
                return;
            }

            using var rejectedStore = config.SecurityConfiguration.RejectedCertificateStore.OpenStore(_telemetry);
            var existingRejected = await rejectedStore.FindByThumbprintAsync(certificate.Thumbprint, cancellationToken);
            if (existingRejected.Count > 0)
            {
                DisposeAll(existingRejected);
                return;
            }

            using var publicOnly = X509CertificateLoader.LoadCertificate(certificate.RawData);
            await rejectedStore.AddAsync(publicOnly, ct: cancellationToken);
        }
        finally
        {
            _syncLock.Release();
        }
    }

    public static string ValidateStrictThumbprint(string? thumbprint)
    {
        if (string.IsNullOrEmpty(thumbprint) || !StrictThumbprintRegex().IsMatch(thumbprint))
        {
            throw new ArgumentException(
                "Thumbprint inválido. Deve conter exatamente 40 a 64 caracteres hexadecimais sem separadores.",
                nameof(thumbprint));
        }

        return thumbprint.ToUpperInvariant();
    }

    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        _syncLock.Dispose();
    }

    private async Task SaveRejectedCertificateSafeAsync(X509Certificate2 certificate)
    {
        try
        {
            using var clone = X509CertificateLoader.LoadCertificate(certificate.RawData);
            await SaveRejectedCertificateAsync(clone, CancellationToken.None);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            HubLog.RejectedCertificateSaveError(_logger, ex);
        }
    }

    private async Task<ApplicationConfiguration> EnsureInitializedLockedAsync(CancellationToken cancellationToken)
    {
        if (_configuration is not null)
        {
            return _configuration;
        }

        EnsureStoreDirectoriesExist();

        var config = BuildBaseApplicationConfiguration(autoAcceptUntrustedCertificate: false);
        await config.ValidateAsync(ApplicationType.Client, cancellationToken);

        try
        {
            var app = new ApplicationInstance(config, _telemetry);
            var hasAppCert = await app.CheckApplicationInstanceCertificatesAsync(
                silent: true,
                ct: cancellationToken);

            if (!hasAppCert)
            {
                HubLog.OwnCertificatePrivateKeyRecovery(
                    _logger,
                    OwnStorePath,
                    "CheckApplicationInstanceCertificatesAsync retornou falso",
                    null);
                var (recoveredConfig, _) = await CleanOwnStoreAndRegenerateLockedAsync(cancellationToken);
                return recoveredConfig;
            }

            var ownCert = await config.SecurityConfiguration.ApplicationCertificate.FindAsync(
                needPrivateKey: true,
                applicationUri: config.ApplicationUri,
                telemetry: _telemetry,
                ct: cancellationToken);

            if (!TryValidatePrivateKey(ownCert, out var failureReason))
            {
                ownCert?.Dispose();
                HubLog.OwnCertificatePrivateKeyRecovery(
                    _logger,
                    OwnStorePath,
                    failureReason ?? "chave privada ausente ou inacessível",
                    null);
                var (recoveredConfig, _) = await CleanOwnStoreAndRegenerateLockedAsync(cancellationToken);
                return recoveredConfig;
            }

            await config.CertificateValidator.UpdateAsync(config.SecurityConfiguration, null, cancellationToken);
            _configuration = config;
            return config;
        }
        catch (Exception ex) when (ex is ServiceResultException or CryptographicException or IOException or UnauthorizedAccessException)
        {
            HubLog.OwnCertificatePrivateKeyRecovery(_logger, OwnStorePath, ex.Message, ex);
            var (recoveredConfig, _) = await CleanOwnStoreAndRegenerateLockedAsync(cancellationToken);
            return recoveredConfig;
        }
    }

    private async Task<(ApplicationConfiguration Config, X509Certificate2 OwnCertificate)> EnsureInitializedWithPrivateKeyLockedAsync(
        CancellationToken cancellationToken)
    {
        var config = await EnsureInitializedLockedAsync(cancellationToken);

        try
        {
            var diskCert = await LoadOwnCertificateWithPrivateKeyFromDiskAsync(config, cancellationToken);
            if (TryValidatePrivateKey(diskCert, out var failureReason))
            {
                var cachedCert = config.SecurityConfiguration.ApplicationCertificate.Certificate;
                if (cachedCert is not null &&
                    string.Equals(cachedCert.Thumbprint, diskCert!.Thumbprint, StringComparison.OrdinalIgnoreCase) &&
                    TryValidatePrivateKey(cachedCert, out _))
                {
                    if (!ReferenceEquals(cachedCert, diskCert))
                    {
                        diskCert.Dispose();
                    }

                    return (config, cachedCert);
                }

                config.SecurityConfiguration.ApplicationCertificate.Certificate = diskCert;
                return (config, diskCert!);
            }

            diskCert?.Dispose();
            HubLog.OwnCertificatePrivateKeyRecovery(
                _logger,
                OwnStorePath,
                failureReason ?? "chave privada ausente ou inacessível no disco",
                null);
        }
        catch (Exception ex) when (ex is ServiceResultException or CryptographicException or IOException or UnauthorizedAccessException)
        {
            HubLog.OwnCertificatePrivateKeyRecovery(_logger, OwnStorePath, ex.Message, ex);
        }

        return await CleanOwnStoreAndRegenerateLockedAsync(cancellationToken);
    }

    private async Task<(ApplicationConfiguration Config, X509Certificate2 OwnCertificate)> CleanOwnStoreAndRegenerateLockedAsync(
        CancellationToken cancellationToken)
    {
        EnsureStoreDirectoriesExist();
        _configuration = null;

        CleanDirectoryFiles(Path.Combine(OwnStorePath, "certs"));
        CleanDirectoryFiles(Path.Combine(OwnStorePath, "private"));

        var config = BuildBaseApplicationConfiguration(autoAcceptUntrustedCertificate: false);
        await config.ValidateAsync(ApplicationType.Client, cancellationToken);
        config.SecurityConfiguration.ApplicationCertificate.Certificate = null;

        var app = new ApplicationInstance(config, _telemetry);
        var hasCert = await app.CheckApplicationInstanceCertificatesAsync(
            silent: true,
            ct: cancellationToken);

        if (!hasCert)
        {
            throw new InvalidOperationException("Não foi possível gerar o novo certificado OPC UA próprio.");
        }

        var regenerated = await config.SecurityConfiguration.ApplicationCertificate.FindAsync(
            needPrivateKey: true,
            applicationUri: config.ApplicationUri,
            telemetry: _telemetry,
            ct: cancellationToken);

        if (!TryValidatePrivateKey(regenerated, out var failureReason))
        {
            regenerated?.Dispose();
            throw new InvalidOperationException(
                $"Certificado OPC UA próprio regenerado sem chave privada acessível: {failureReason}");
        }

        await config.CertificateValidator.UpdateAsync(config.SecurityConfiguration, null, cancellationToken);
        _configuration = config;
        return (config, regenerated!);
    }

    private async Task<X509Certificate2?> LoadOwnCertificateWithPrivateKeyFromDiskAsync(
        ApplicationConfiguration config,
        CancellationToken cancellationToken)
    {
        var appCertId = config.SecurityConfiguration.ApplicationCertificate;
        var probeIdentifier = new CertificateIdentifier
        {
            StoreType = CertificateStoreType.Directory,
            StorePath = OwnStorePath,
            SubjectName = appCertId.SubjectName,
            Thumbprint = appCertId.Thumbprint,
            CertificateType = appCertId.CertificateType
        };

        return await probeIdentifier.LoadPrivateKeyExAsync(
            config.SecurityConfiguration.CertificatePasswordProvider,
            config.ApplicationUri,
            _telemetry,
            cancellationToken);
    }

    private static bool TryValidatePrivateKey(X509Certificate2? certificate, out string? failureReason)
    {
        if (certificate is null)
        {
            failureReason = "certificado próprio não encontrado com chave privada";
            return false;
        }

        if (!certificate.HasPrivateKey)
        {
            failureReason = $"certificado {certificate.Thumbprint} não possui chave privada (HasPrivateKey=false)";
            return false;
        }

        try
        {
            using var rsa = certificate.GetRSAPrivateKey();
            if (rsa is null)
            {
                failureReason = $"GetRSAPrivateKey() retornou nulo para certificado {certificate.Thumbprint}";
                return false;
            }

            _ = rsa.KeySize;
            failureReason = null;
            return true;
        }
        catch (CryptographicException ex)
        {
            failureReason = $"chave privada inacessível para certificado {certificate.Thumbprint}: {ex.Message}";
            return false;
        }
    }

    private ApplicationConfiguration BuildBaseApplicationConfiguration(bool autoAcceptUntrustedCertificate)
    {
        var hostSegment = SanitizeUriSegment(Utils.GetHostName());

        return new ApplicationConfiguration(_telemetry)
        {
            ApplicationName = SystemInfoService.AppName,
            ApplicationUri = $"urn:{hostSegment}:IaOpcClient",
            ProductUri = "https://github.com/milson-rodrigues/ia-opc-ua-client",
            ApplicationType = ApplicationType.Client,
            SecurityConfiguration = new SecurityConfiguration
            {
                ApplicationCertificate = new CertificateIdentifier
                {
                    StoreType = CertificateStoreType.Directory,
                    StorePath = OwnStorePath,
                    SubjectName = $"CN=IA OPC Client, O=IaOpcClient, DC={hostSegment}"
                },
                TrustedPeerCertificates = new CertificateTrustList
                {
                    StoreType = CertificateStoreType.Directory,
                    StorePath = TrustedStorePath
                },
                TrustedIssuerCertificates = new CertificateTrustList
                {
                    StoreType = CertificateStoreType.Directory,
                    StorePath = IssuersStorePath
                },
                RejectedCertificateStore = new CertificateTrustList
                {
                    StoreType = CertificateStoreType.Directory,
                    StorePath = RejectedStorePath
                },
                AutoAcceptUntrustedCertificates = autoAcceptUntrustedCertificate,
                RejectSHA1SignedCertificates = true,
                MinimumCertificateKeySize = DefaultRsaKeySize,
                AddAppCertToTrustedStore = false
            },
            TransportConfigurations = [],
            TransportQuotas = new TransportQuotas
            {
                OperationTimeout = 30000,
                MaxStringLength = 1048576,
                MaxByteStringLength = 4194304,
                MaxArrayLength = 65535,
                MaxMessageSize = 4194304,
                MaxBufferSize = 65535,
                ChannelLifetime = 300000,
                SecurityTokenLifetime = 3600000
            },
            ClientConfiguration = new ClientConfiguration
            {
                DefaultSessionTimeout = 60000,
                MinSubscriptionLifetime = 10000
            },
            DisableHiResClock = false
        };
    }

    private static async Task AppendStoreCertificatesAsync(
        ICertificateStore store,
        CertificateStoreKind storeKind,
        List<CertificateInfoDto> target,
        CancellationToken cancellationToken)
    {
        var certificates = await store.EnumerateAsync(cancellationToken);
        foreach (var cert in certificates)
        {
            try
            {
                target.Add(MapCertificateInfo(cert, storeKind));
            }
            finally
            {
                cert.Dispose();
            }
        }
    }

    private static CertificateInfoDto MapCertificateInfo(X509Certificate2 cert, CertificateStoreKind storeKind)
    {
        var appUris = X509Utils.GetApplicationUrisFromCertificate(cert);
        return new CertificateInfoDto
        {
            Thumbprint = cert.Thumbprint.ToUpperInvariant(),
            Subject = cert.Subject,
            Issuer = cert.Issuer,
            NotBeforeUtc = new DateTimeOffset(cert.NotBefore.ToUniversalTime(), TimeSpan.Zero),
            NotAfterUtc = new DateTimeOffset(cert.NotAfter.ToUniversalTime(), TimeSpan.Zero),
            Store = storeKind,
            ApplicationUri = appUris.Count > 0 ? appUris[0] : null
        };
    }

    private static void RejectIfContainsPrivateKeyMaterial(byte[] rawBytes)
    {
        // Check ASCII/UTF-8 PEM private key markers first before inspecting binary ASN.1/DER structure
        var asciiText = Encoding.ASCII.GetString(rawBytes);
        if (asciiText.Contains("PRIVATE KEY", StringComparison.OrdinalIgnoreCase))
        {
            throw new ArgumentException("Certificados com chave privada PEM não são permitidos. Envie apenas o certificado público.");
        }

        var contentType = X509Certificate2.GetCertContentType(rawBytes);
        if (contentType == X509ContentType.Pkcs12)
        {
            throw new ArgumentException("Arquivos PKCS#12/PFX não são permitidos. Envie apenas certificado público DER ou PEM.");
        }
    }

    private void EnsureStoreDirectoriesExist()
    {
        Directory.CreateDirectory(OwnStorePath);
        Directory.CreateDirectory(TrustedStorePath);
        Directory.CreateDirectory(RejectedStorePath);
        Directory.CreateDirectory(IssuersStorePath);
    }

    private static void CleanDirectoryFiles(string directoryPath)
    {
        if (!Directory.Exists(directoryPath))
        {
            return;
        }

        foreach (var file in Directory.EnumerateFiles(directoryPath))
        {
            File.Delete(file);
        }
    }

    private static void DisposeAll(X509Certificate2Collection certificates)
    {
        foreach (var cert in certificates)
        {
            cert.Dispose();
        }
    }

    private static string SanitizeUriSegment(string value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return "localhost";
        }

        var sb = new StringBuilder(value.Length);
        foreach (var ch in value)
        {
            if (char.IsLetterOrDigit(ch) || ch is '-' or '.')
            {
                sb.Append(ch);
            }
        }

        return sb.Length > 0 ? sb.ToString() : "localhost";
    }

    [GeneratedRegex("^[0-9A-Fa-f]{40,64}$", RegexOptions.CultureInvariant)]
    private static partial Regex StrictThumbprintRegex();
}
