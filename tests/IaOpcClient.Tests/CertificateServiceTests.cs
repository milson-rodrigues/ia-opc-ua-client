using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using IaOpcClient.Hub.Endpoints;
using IaOpcClient.Hub.Security;
using IaOpcClient.Hub.Services;
using IaOpcClient.Shared.Contracts;
using IaOpcClient.Shared.Paths;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace IaOpcClient.Tests;

public sealed class CertificateServiceTests
{
    [Fact]
    public async Task Certificates_AutoCreateOwn_ExportDerAndPemWithoutPrivateKey_AndRegenerate()
    {
        using var factory = new HubWebApplicationFactory();
        using var client = CreateAuthenticatedClient(factory);

        // 1. Auto-created own certificate appears in list
        var list = await client.GetFromJsonAsync<CertificateInfoDto[]>("/api/certificates", ContractJson.SerializerOptions);
        Assert.NotNull(list);
        var ownCert = Assert.Single(list, c => c.Store == CertificateStoreKind.Own);
        Assert.Equal(40, ownCert.Thumbprint.Length);
        Assert.Contains("IA OPC Client", ownCert.Subject, StringComparison.Ordinal);

        // 2. Export DER -> valid public-only X.509 certificate, NEVER private key
        using var derResp = await client.GetAsync("/api/certificates/own/export?format=der");
        Assert.Equal(HttpStatusCode.OK, derResp.StatusCode);
        var derBytes = await derResp.Content.ReadAsByteArrayAsync();
        Assert.NotEmpty(derBytes);

        using var loadedDer = X509CertificateLoader.LoadCertificate(derBytes);
        Assert.False(loadedDer.HasPrivateKey);
        Assert.Equal(ownCert.Thumbprint, loadedDer.Thumbprint.ToUpperInvariant());
        using (var rsa = loadedDer.GetRSAPublicKey())
        {
            Assert.NotNull(rsa);
            Assert.True(rsa.KeySize >= 2048);
        }

        // 3. Export PEM -> public cert only, NO PRIVATE KEY marker
        using var pemResp = await client.GetAsync("/api/certificates/own/export?format=pem");
        Assert.Equal(HttpStatusCode.OK, pemResp.StatusCode);
        var pemText = await pemResp.Content.ReadAsStringAsync();
        Assert.Contains("-----BEGIN CERTIFICATE-----", pemText, StringComparison.Ordinal);
        Assert.DoesNotContain("PRIVATE KEY", pemText, StringComparison.OrdinalIgnoreCase);

        // 4. Invalid format -> 400
        using var badFormatResp = await client.GetAsync("/api/certificates/own/export?format=pfx");
        Assert.Equal(HttpStatusCode.BadRequest, badFormatResp.StatusCode);

        // 5. Regenerate own cert -> new thumbprint
        using var regenResp = await client.PostAsync("/api/certificates/own/regenerate", content: null);
        Assert.Equal(HttpStatusCode.OK, regenResp.StatusCode);
        var regenerated = await regenResp.Content.ReadFromJsonAsync<CertificateInfoDto>(ContractJson.SerializerOptions);
        Assert.NotNull(regenerated);
        Assert.Equal(CertificateStoreKind.Own, regenerated.Store);
        Assert.NotEqual(ownCert.Thumbprint, regenerated.Thumbprint);
    }

    [Fact]
    public async Task Certificates_ImportTrustRejectDelete_AndRejectMaliciousInputs()
    {
        using var factory = new HubWebApplicationFactory();
        using var client = CreateAuthenticatedClient(factory);

        using var peerCertWithKey = CreateSelfSignedTestCertificate("CN=PeerPlantServer");
        var publicDer = peerCertWithKey.Export(X509ContentType.Cert);
        var publicPemBytes = Encoding.UTF8.GetBytes(peerCertWithKey.ExportCertificatePem());
        var pfxBytes = peerCertWithKey.Export(X509ContentType.Pkcs12, "secret");
        var thumbprint = peerCertWithKey.Thumbprint.ToUpperInvariant();

        // 1. Reject PFX/PKCS#12 import
        using var pfxResp = await client.PostAsJsonAsync(
            "/api/certificates/import",
            new ImportCertificateRequest(Base64: Convert.ToBase64String(pfxBytes), FileName: "server.der", Trust: true),
            ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.BadRequest, pfxResp.StatusCode);

        // 2. Reject PEM containing private key
        var combinedPem = peerCertWithKey.ExportCertificatePem() + "\n" +
                          peerCertWithKey.GetRSAPrivateKey()!.ExportPkcs8PrivateKeyPem();
        using var privPemResp = await client.PostAsJsonAsync(
            "/api/certificates/import",
            new ImportCertificateRequest(CertificateBase64: Convert.ToBase64String(Encoding.UTF8.GetBytes(combinedPem)), FileName: "key.pem", Trust: true),
            ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.BadRequest, privPemResp.StatusCode);

        // 3. Reject oversized (> 64 KB) import
        var oversized = new byte[(64 * 1024) + 16];
        using var oversizedResp = await client.PostAsJsonAsync(
            "/api/certificates/import",
            new ImportCertificateRequest(Base64: Convert.ToBase64String(oversized), FileName: "big.der", Trust: false),
            ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.BadRequest, oversizedResp.StatusCode);

        // 3b. Reject invalid/random non-X.509 bytes with HTTP 400 (must NOT return 500)
        var randomGarbage = new byte[64];
        RandomNumberGenerator.Fill(randomGarbage);
        using var garbageResp = await client.PostAsJsonAsync(
            "/api/certificates/import",
            new ImportCertificateRequest(CertificateBase64: Convert.ToBase64String(randomGarbage), FileName: "garbage.der", Trust: false),
            ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.BadRequest, garbageResp.StatusCode);

        var certService = factory.Services.GetRequiredService<IaOpcClient.Hub.Services.OpcUaCertificateService>();
        await Assert.ThrowsAsync<ArgumentException>(() =>
            certService.ImportCertificateAsync(Convert.ToBase64String(randomGarbage), "garbage.der", trust: false));

        // 4. Import valid public DER into rejected store (via base64)
        using var importResp = await client.PostAsJsonAsync(
            "/api/certificates/import",
            new ImportCertificateRequest(Base64: Convert.ToBase64String(publicDer), FileName: "peer.der", Trust: false),
            ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.OK, importResp.StatusCode);
        var imported = await importResp.Content.ReadFromJsonAsync<CertificateInfoDto>(ContractJson.SerializerOptions);
        Assert.NotNull(imported);
        Assert.Equal(thumbprint, imported.Thumbprint);
        Assert.Equal(CertificateStoreKind.Rejected, imported.Store);

        // 5. Reject path-traversal & non-hex thumbprints
        string[] maliciousThumbprints =
        [
            "../own/certs/abc",
            @"..\..\windows\system32",
            "ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ",
            "1234",
            "ABCDEF0123456789ABCDEF0123456789ABCDEF0!"
        ];

        foreach (var badThumb in maliciousThumbprints)
        {
            using var badResp = await client.PostAsJsonAsync(
                "/api/certificates/trust",
                new TrustCertificateRequest { Thumbprint = badThumb, Action = CertificateTrustAction.Delete },
                ContractJson.SerializerOptions);
            Assert.Equal(HttpStatusCode.BadRequest, badResp.StatusCode);
        }

        // 6. Trust: Rejected -> Trusted
        using var trustResp = await client.PostAsJsonAsync(
            "/api/certificates/trust",
            new TrustCertificateRequest { Thumbprint = thumbprint, Action = CertificateTrustAction.Trust },
            ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.OK, trustResp.StatusCode);

        var afterTrust = await client.GetFromJsonAsync<CertificateInfoDto[]>("/api/certificates", ContractJson.SerializerOptions);
        Assert.NotNull(afterTrust);
        Assert.Contains(afterTrust, c => c.Thumbprint == thumbprint && c.Store == CertificateStoreKind.Trusted);
        Assert.DoesNotContain(afterTrust, c => c.Thumbprint == thumbprint && c.Store == CertificateStoreKind.Rejected);

        // 7. Reject: Trusted -> Rejected
        using var rejectResp = await client.PostAsJsonAsync(
            "/api/certificates/trust",
            new TrustCertificateRequest { Thumbprint = thumbprint, Action = CertificateTrustAction.Reject },
            ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.OK, rejectResp.StatusCode);

        var afterReject = await client.GetFromJsonAsync<CertificateInfoDto[]>("/api/certificates", ContractJson.SerializerOptions);
        Assert.NotNull(afterReject);
        Assert.Contains(afterReject, c => c.Thumbprint == thumbprint && c.Store == CertificateStoreKind.Rejected);

        // 8. Delete: removes from store
        using var deleteResp = await client.PostAsJsonAsync(
            "/api/certificates/trust",
            new TrustCertificateRequest { Thumbprint = thumbprint, Action = CertificateTrustAction.Delete },
            ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.OK, deleteResp.StatusCode);

        var afterDelete = await client.GetFromJsonAsync<CertificateInfoDto[]>("/api/certificates", ContractJson.SerializerOptions);
        Assert.NotNull(afterDelete);
        Assert.DoesNotContain(afterDelete, c => c.Thumbprint == thumbprint);

        // 9. Import public PEM directly as Trusted (via certificateBase64 matching frontend)
        using var importPemResp = await client.PostAsJsonAsync(
            "/api/certificates/import",
            new ImportCertificateRequest(CertificateBase64: Convert.ToBase64String(publicPemBytes), FileName: "peer.pem", Trust: true),
            ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.OK, importPemResp.StatusCode);
        var importedPem = await importPemResp.Content.ReadFromJsonAsync<CertificateInfoDto>(ContractJson.SerializerOptions);
        Assert.NotNull(importedPem);
        Assert.Equal(CertificateStoreKind.Trusted, importedPem.Store);
    }

    [Fact]
    public async Task OwnCertificate_WhenPrivateKeyDeleted_AutoRecoversOnInitSessionAndList()
    {
        var tempRoot = CreateTempDirectory();
        try
        {
            var paths = new PortablePaths(tempRoot);
            string originalThumbprint;

            using (var initialService = new OpcUaCertificateService(paths, NullLogger<OpcUaCertificateService>.Instance))
            {
                var config = await initialService.GetOrInitializeConfigurationAsync();
                var ownCert = await config.SecurityConfiguration.ApplicationCertificate.FindAsync(
                    needPrivateKey: true,
                    applicationUri: null,
                    telemetry: initialService.Telemetry);
                Assert.NotNull(ownCert);
                originalThumbprint = ownCert.Thumbprint.ToUpperInvariant();
                Assert.True(ownCert.HasPrivateKey);
                using var rsa = ownCert.GetRSAPrivateKey();
                Assert.NotNull(rsa);
            }

            // Simulate portable folder copied without own/private/ (keeping only .der in own/certs/)
            var privateDir = Path.Combine(paths.PkiDirectory, "own", "private");
            Assert.True(Directory.Exists(privateDir));
            var privateFiles = Directory.GetFiles(privateDir);
            Assert.NotEmpty(privateFiles);
            foreach (var file in privateFiles)
            {
                File.Delete(file);
            }

            using var recoveredService = new OpcUaCertificateService(paths, NullLogger<OpcUaCertificateService>.Instance);

            var recoveredConfig = await recoveredService.GetOrInitializeConfigurationAsync();
            var recoveredOwn = await recoveredConfig.SecurityConfiguration.ApplicationCertificate.FindAsync(
                needPrivateKey: true,
                applicationUri: null,
                telemetry: recoveredService.Telemetry);
            Assert.NotNull(recoveredOwn);
            Assert.True(recoveredOwn.HasPrivateKey);
            Assert.NotEqual(originalThumbprint, recoveredOwn.Thumbprint.ToUpperInvariant());
            using (var rsa = recoveredOwn.GetRSAPrivateKey())
            {
                Assert.NotNull(rsa);
                Assert.True(rsa.KeySize >= 2048);
            }

            var sessionConfig = await recoveredService.CreateSessionConfigurationAsync(autoAcceptUntrustedCertificate: false);
            var sessionCert = sessionConfig.SecurityConfiguration.ApplicationCertificate.Certificate;
            Assert.NotNull(sessionCert);
            Assert.True(sessionCert.HasPrivateKey);
            using (var sessionRsa = sessionCert.GetRSAPrivateKey())
            {
                Assert.NotNull(sessionRsa);
            }

            var certs = await recoveredService.ListCertificatesAsync();
            var recoveredOwnThumbprint = recoveredOwn.Thumbprint.ToUpperInvariant();
            var listedOwn = Assert.Single(certs, c => c.Store == CertificateStoreKind.Own);
            Assert.Equal(recoveredOwnThumbprint, listedOwn.Thumbprint);

            // Also verify recovery if own/private/ is deleted while the service is already initialized
            foreach (var file in Directory.GetFiles(privateDir))
            {
                File.Delete(file);
            }

            var runtimeRecoveredSession = await recoveredService.CreateSessionConfigurationAsync(autoAcceptUntrustedCertificate: false);
            var runtimeCert = runtimeRecoveredSession.SecurityConfiguration.ApplicationCertificate.Certificate;
            Assert.NotNull(runtimeCert);
            Assert.True(runtimeCert.HasPrivateKey);
            var runtimeCertThumbprint = runtimeCert.Thumbprint.ToUpperInvariant();
            Assert.NotEqual(recoveredOwnThumbprint, runtimeCertThumbprint);
            using (var runtimeRsa = runtimeCert.GetRSAPrivateKey())
            {
                Assert.NotNull(runtimeRsa);
            }

            // Also verify ListCertificatesAsync recovers if own/private/ is deleted at runtime
            foreach (var file in Directory.GetFiles(privateDir))
            {
                File.Delete(file);
            }

            var certsAfterRuntimeDelete = await recoveredService.ListCertificatesAsync();
            var listedAfterRuntimeDelete = Assert.Single(certsAfterRuntimeDelete, c => c.Store == CertificateStoreKind.Own);
            Assert.NotEqual(runtimeCertThumbprint, listedAfterRuntimeDelete.Thumbprint);

            // Also verify ExportOwnPublicCertificateAsync recovers if own/private/ is deleted at runtime
            foreach (var file in Directory.GetFiles(privateDir))
            {
                File.Delete(file);
            }

            var (exportedDer, contentType, fileName) = await recoveredService.ExportOwnPublicCertificateAsync("der");
            Assert.Equal("application/pkix-cert", contentType);
            Assert.Equal("ia-opc-client.der", fileName);
            using var loadedExported = X509CertificateLoader.LoadCertificate(exportedDer);
            Assert.False(loadedExported.HasPrivateKey);
            var exportedThumbprint = loadedExported.Thumbprint.ToUpperInvariant();
            Assert.NotEqual(listedAfterRuntimeDelete.Thumbprint, exportedThumbprint);

            var certsAfterExportRecovery = await recoveredService.ListCertificatesAsync();
            var listedAfterExportRecovery = Assert.Single(certsAfterExportRecovery, c => c.Store == CertificateStoreKind.Own);
            Assert.Equal(exportedThumbprint, listedAfterExportRecovery.Thumbprint);
        }
        finally
        {
            TryDeleteDirectory(tempRoot);
        }
    }

    [Fact]
    public async Task OwnCertificate_WhenPrivateKeyCorrupted_AutoRecoversOnInitAndRegenerate()
    {
        var tempRoot = CreateTempDirectory();
        try
        {
            var paths = new PortablePaths(tempRoot);
            var privateDir = Path.Combine(paths.PkiDirectory, "own", "private");
            string initialThumbprint;

            using (var initialService = new OpcUaCertificateService(paths, NullLogger<OpcUaCertificateService>.Instance))
            {
                var config = await initialService.GetOrInitializeConfigurationAsync();
                var ownCert = await config.SecurityConfiguration.ApplicationCertificate.FindAsync(
                    needPrivateKey: true,
                    applicationUri: null,
                    telemetry: initialService.Telemetry);
                Assert.NotNull(ownCert);
                initialThumbprint = ownCert.Thumbprint.ToUpperInvariant();
            }

            // Corrupt all files in own/private/ with invalid bytes
            var corruptBytes = new byte[] { 0xDE, 0xAD, 0xBE, 0xEF, 0x00, 0x11, 0x22, 0x33 };
            foreach (var file in Directory.GetFiles(privateDir))
            {
                await File.WriteAllBytesAsync(file, corruptBytes);
            }

            string afterInitThumbprint;
            using (var initRecoveryService = new OpcUaCertificateService(paths, NullLogger<OpcUaCertificateService>.Instance))
            {
                var config = await initRecoveryService.GetOrInitializeConfigurationAsync();
                var ownCert = await config.SecurityConfiguration.ApplicationCertificate.FindAsync(
                    needPrivateKey: true,
                    applicationUri: null,
                    telemetry: initRecoveryService.Telemetry);
                Assert.NotNull(ownCert);
                Assert.True(ownCert.HasPrivateKey);
                afterInitThumbprint = ownCert.Thumbprint.ToUpperInvariant();
                Assert.NotEqual(initialThumbprint, afterInitThumbprint);
                using var rsa = ownCert.GetRSAPrivateKey();
                Assert.NotNull(rsa);
            }

            // Corrupt own/private/ again and call RegenerateOwnCertificateAsync directly on a fresh instance
            foreach (var file in Directory.GetFiles(privateDir))
            {
                await File.WriteAllBytesAsync(file, corruptBytes);
            }

            using (var regenService = new OpcUaCertificateService(paths, NullLogger<OpcUaCertificateService>.Instance))
            {
                var regenerated = await regenService.RegenerateOwnCertificateAsync();
                Assert.Equal(CertificateStoreKind.Own, regenerated.Store);
                Assert.NotEqual(afterInitThumbprint, regenerated.Thumbprint);

                var sessionConfig = await regenService.CreateSessionConfigurationAsync(autoAcceptUntrustedCertificate: false);
                var sessionCert = sessionConfig.SecurityConfiguration.ApplicationCertificate.Certificate;
                Assert.NotNull(sessionCert);
                Assert.True(sessionCert.HasPrivateKey);
                Assert.Equal(regenerated.Thumbprint, sessionCert.Thumbprint.ToUpperInvariant());
                using (var rsa = sessionCert.GetRSAPrivateKey())
                {
                    Assert.NotNull(rsa);
                }

                // Regenerating while an active session holds a reference to the previous cert must NOT dispose it
                var regeneratedAgain = await regenService.RegenerateOwnCertificateAsync();
                Assert.NotEqual(regenerated.Thumbprint, regeneratedAgain.Thumbprint);
                Assert.Equal(regenerated.Thumbprint, sessionCert.Thumbprint.ToUpperInvariant());
                using (var stillAccessibleRsa = sessionCert.GetRSAPrivateKey())
                {
                    Assert.NotNull(stillAccessibleRsa);
                }
            }
        }
        finally
        {
            TryDeleteDirectory(tempRoot);
        }
    }

    [Fact]
    public async Task OwnCertificate_WhenPkiDirectoryCopiedToNewPath_LoadsIntactWithPrivateKey()
    {
        var sourceRoot = CreateTempDirectory();
        var targetRoot = CreateTempDirectory();
        try
        {
            var sourcePaths = new PortablePaths(sourceRoot);
            string originalThumbprint;

            using (var sourceService = new OpcUaCertificateService(sourcePaths, NullLogger<OpcUaCertificateService>.Instance))
            {
                var config = await sourceService.GetOrInitializeConfigurationAsync();
                var ownCert = await config.SecurityConfiguration.ApplicationCertificate.FindAsync(
                    needPrivateKey: true,
                    applicationUri: null,
                    telemetry: sourceService.Telemetry);
                Assert.NotNull(ownCert);
                Assert.True(ownCert.HasPrivateKey);
                originalThumbprint = ownCert.Thumbprint.ToUpperInvariant();
            }

            var targetPaths = new PortablePaths(targetRoot);
            CopyDirectoryRecursive(sourcePaths.PkiDirectory, targetPaths.PkiDirectory);

            using var targetService = new OpcUaCertificateService(targetPaths, NullLogger<OpcUaCertificateService>.Instance);
            var loadedConfig = await targetService.GetOrInitializeConfigurationAsync();
            var loadedCert = await loadedConfig.SecurityConfiguration.ApplicationCertificate.FindAsync(
                needPrivateKey: true,
                applicationUri: null,
                telemetry: targetService.Telemetry);
            Assert.NotNull(loadedCert);
            Assert.True(loadedCert.HasPrivateKey);
            Assert.Equal(originalThumbprint, loadedCert.Thumbprint.ToUpperInvariant());
            using (var rsa = loadedCert.GetRSAPrivateKey())
            {
                Assert.NotNull(rsa);
                Assert.True(rsa.KeySize >= 2048);
            }

            var sessionConfig = await targetService.CreateSessionConfigurationAsync(autoAcceptUntrustedCertificate: false);
            var sessionCert = sessionConfig.SecurityConfiguration.ApplicationCertificate.Certificate;
            Assert.NotNull(sessionCert);
            Assert.Equal(originalThumbprint, sessionCert.Thumbprint.ToUpperInvariant());
            using (var sessionRsa = sessionCert.GetRSAPrivateKey())
            {
                Assert.NotNull(sessionRsa);
            }
        }
        finally
        {
            TryDeleteDirectory(sourceRoot);
            TryDeleteDirectory(targetRoot);
        }
    }

    private static string CreateTempDirectory()
    {
        var path = Path.Combine(Path.GetTempPath(), "IaOpcClientCertTests_" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(path);
        return path;
    }

    private static void CopyDirectoryRecursive(string sourceDir, string destinationDir)
    {
        Directory.CreateDirectory(destinationDir);
        foreach (var file in Directory.GetFiles(sourceDir))
        {
            var destFile = Path.Combine(destinationDir, Path.GetFileName(file));
            File.Copy(file, destFile, overwrite: true);
        }

        foreach (var subDir in Directory.GetDirectories(sourceDir))
        {
            var destSubDir = Path.Combine(destinationDir, Path.GetFileName(subDir));
            CopyDirectoryRecursive(subDir, destSubDir);
        }
    }

    private static void TryDeleteDirectory(string path)
    {
        try
        {
            if (Directory.Exists(path))
            {
                Directory.Delete(path, recursive: true);
            }
        }
        catch (IOException)
        {
        }
        catch (UnauthorizedAccessException)
        {
        }
    }

    private static X509Certificate2 CreateSelfSignedTestCertificate(string subjectName)
    {
        using var rsa = RSA.Create(2048);
        var req = new CertificateRequest(subjectName, rsa, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        var now = DateTimeOffset.UtcNow;
        return req.CreateSelfSigned(now.AddMinutes(-5), now.AddYears(1));
    }

    private static HttpClient CreateAuthenticatedClient(HubWebApplicationFactory factory)
    {
        var token = factory.Services.GetRequiredService<SessionTokenService>().CurrentToken;
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Add(SessionTokenService.HeaderName, token);
        return client;
    }
}
