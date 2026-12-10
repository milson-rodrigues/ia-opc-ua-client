using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using IaOpcClient.Hub.Endpoints;
using IaOpcClient.Hub.Security;
using IaOpcClient.Shared.Contracts;
using Microsoft.Extensions.DependencyInjection;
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
