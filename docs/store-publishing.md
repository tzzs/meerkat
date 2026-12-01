# Publishing to the Microsoft Store

[中文](#中文) · [English](#english)

## 中文

这份文档说明 Meerkat 如何通过 GitHub Actions 把已签名的 NSIS 安装包提交到 Microsoft Store。流水线只做后续更新提交。首次发布必须在 Partner Center 手动完成。

Meerkat 的 Windows 产物是 NSIS EXE，不是 MSIX。Microsoft Store 的 Win32 提交流程要求安装包和其中的 PE 文件都有受信任 CA 签名，并要求安装包放在公开的 HTTPS URL 上。流水线不会上传安装包，也不会创建应用。

### 这份流水线做什么

`.github/workflows/store-publish.yml` 只能手动触发，不会跟随 release 自动运行。

1. 检查四个 Partner Center secrets 和两个发布输入。缺少配置时输出一条 notice，跳过 Store 步骤，任务仍然成功。构建仍会运行。
2. 检出指定版本或 ref。
3. 用与 release 流程相同的 Node、pnpm 和 Rust 版本构建 Tauri 产物。
4. 检查 NSIS 安装包，打印 SHA-256，并在未签名时给出警告。
5. 安装 Microsoft Store Developer CLI，配置凭据，读取当前提交 JSON，更新 `packageUrl`，然后调用 `msstore submission update` 和 `msstore submission publish`。

流水线不等待认证结果。提交之后，认证和上架仍由 Microsoft Store 处理。

### 前置条件

- Windows 10/11 x64 的 Tauri NSIS 安装包。
- 安装包和其中的所有 PE 文件都已用受信任 CA 签名。证书链必须能追溯到 Microsoft Trusted Root Program。未签名的安装包会在认证阶段被退回。
- 安装包是独立的离线安装程序，不是下载器。Tauri 的 NSIS 安装包符合这一点。
- 安装包放在公开、带版本号、内容不变的 HTTPS URL 上。Store 会从这个 URL 下载安装包。
- 应用已经在 Partner Center 创建并完成首次发布。CLI 只能更新已发布的应用。
- Microsoft 当前的 CLI 更新文档只覆盖免费产品。付费产品可能仍需在 Partner Center 操作。

### Partner Center 与 Entra 配置

1. 在 Partner Center 注册为 Windows 应用开发者，并创建 Meerkat 应用。记下 MSI/EXE 产品的 Product ID（GUID）。
2. 完成首次提交。在 Packages 页填写安装包 URL、x64 架构、支持的语言和安装参数。Tauri 的 NSIS 安装包使用 `/S` 静默安装。然后完成年龄分级、商店列表和定价，提交并等待应用发布。
3. 把组织的 Microsoft Entra ID 目录关联到 Partner Center。关联目录和首次添加应用需要目录的 Global administrator。
4. 在 Entra 管理中心注册一个应用。复制 Tenant ID 和 Application (client) ID，在 Certificates & secrets 里创建一个 client secret 并立即保存值。
5. 在 Partner Center 的 Account settings > User management 里添加这个 Entra 应用，分配 Manager 角色。Store 提交 API 的权限来自这个角色。流水线不需要 Microsoft Graph 权限。CLI 请求的 scope 是 `https://api.store.microsoft.com/.default`。
6. 在 Partner Center 的 Account settings > Developer settings 或 Identifiers 里找到 Seller ID。

### 四个 secret

在 GitHub 仓库的 Settings > Secrets and variables > Actions 里添加：

| Secret | 含义 |
| --- | --- |
| `PARTNER_CENTER_TENANT_ID` | 关联到 Partner Center 的 Entra 目录 Tenant ID。 |
| `PARTNER_CENTER_SELLER_ID` | Partner Center 的 Seller ID，也叫 Publisher ID。 |
| `PARTNER_CENTER_CLIENT_ID` | Entra 应用的 Application (client) ID。 |
| `PARTNER_CENTER_CLIENT_SECRET` | Entra 应用的 client secret 值。 |

### 工作流输入

| 输入 | 必填 | 含义 |
| --- | --- | --- |
| `version` | 否 | 要构建的版本或 ref。`0.3.0` 会检出 `meerkat-v0.3.0`。也可以直接写 tag 或分支名。留空使用运行时选择的 ref。 |
| `product_id` | 发布时必填 | Partner Center 里 MSI/EXE 应用的 Product ID（GUID）。 |
| `installer_url` | 发布时必填 | 已签名安装包的公开 HTTPS URL。这个 URL 必须只提供本次提交的安装包，内容不能变化。 |

### 运行流水线

在 Actions 页面选择 Publish to Microsoft Store，点击 Run workflow。也可以用 CLI：

```powershell
gh workflow run store-publish.yml --ref main `
  -f version=0.3.0 `
  -f product_id="<partner-center-product-id>" `
  -f installer_url="https://example.com/meerkat/0.3.0/Meerkat_0.3.0_x64-setup.exe"
```

先把这次构建出的安装包上传到 `installer_url`。流水线会在日志里打印本地安装包的 SHA-256。确认 URL 提供的是同一份文件。

### 为什么不用 msstore publish

`msstore publish <path>` 是 MSIX 的命令。它需要一个 MSIX 或 `.msixupload`，或者一个 CLI 能打包的项目。Tauri 的 Windows 产物是 NSIS EXE，不是 MSIX。

MSI/EXE 的提交流程不同。Store 不接受 CLI 上传的安装包，它要求提交里包含一个公开的 `packageUrl`，然后自己去下载。对应的命令是 `msstore submission get`、`msstore submission update` 和 `msstore submission publish`。这个工作流使用的就是这三条命令。

如果以后 Meerkat 产出 MSIX，可以另加一个使用 `msstore publish <msix> -id <productId>` 的步骤。

### 常见失败原因

| 现象 | 原因与处理 |
| --- | --- |
| 认证阶段被退回 | 安装包或其中的 PE 文件没有签名，或证书链不受信任。用受信任 CA 签名，并用 `Get-AuthenticodeSignature` 检查。 |
| identity name mismatch | 选择的不是 Partner Center 里保留的应用，或 MSIX 的 Identity Name 与商店身份不一致。MSI/EXE 流程检查 `product_id` 是否是目标应用的 GUID。CLI 不能创建或改名产品。 |
| 版本号重复 | 同一个安装包版本或同一个 `packageUrl` 已经提交过。提升安装包版本，上传新文件到新的 URL，再更新 `packageUrl`。 |
| Store 下载不到安装包 | URL 不是公开 HTTPS，内容变了，或不是独立安装包。换成稳定、带版本号的 URL。 |
| 401 或 403 | Entra 应用没有加到 Partner Center，或没有 Manager 角色。检查四个 secret 和 client secret 是否过期。 |
| `No packageUrl field was found` | 首次提交还没完成，或 `submission get` 返回的结构不同。先在 Partner Center 完成首次发布，再检查 `msstore submission get <productId>` 的输出。 |
| 产品还没发布 | CLI 只能更新已发布的应用。完成首次提交并等待认证通过。 |

## English

This document explains how Meerkat publishes a signed NSIS installer to the Microsoft Store with GitHub Actions. The workflow submits updates only. The first publication must be completed manually in Partner Center.

Meerkat's Windows artifact is an NSIS EXE, not an MSIX. The Microsoft Store Win32 submission flow requires the installer and every PE file inside it to be signed by a trusted CA, and it requires the installer to be hosted at a public HTTPS URL. The workflow does not upload the installer and does not create the app.

### What this workflow does

`.github/workflows/store-publish.yml` is manual-only. It never runs from a release event.

1. It checks the four Partner Center secrets and two publish inputs. When configuration is missing, it prints a notice, skips the Store steps, and the job still succeeds. The build still runs.
2. It checks out the requested version or ref.
3. It builds the Tauri artifact with the same Node, pnpm, and Rust versions as the release workflow.
4. It checks the NSIS installer, prints its SHA-256, and warns when the installer is unsigned.
5. It installs the Microsoft Store Developer CLI, configures the credentials, reads the current submission JSON, updates `packageUrl`, and calls `msstore submission update` and `msstore submission publish`.

The workflow does not wait for certification. Microsoft Store handles certification and listing after the submission.

### Prerequisites

- A Tauri NSIS installer for Windows 10/11 x64.
- The installer and every PE file inside it are signed by a trusted CA. The certificate chain must reach the Microsoft Trusted Root Program. Unsigned installers are rejected during certification.
- The installer is a standalone offline installer, not a downloader. The Tauri NSIS installer meets this requirement.
- The installer is hosted at a public, versioned HTTPS URL whose bytes do not change. The Store downloads the installer from that URL.
- The app already exists in Partner Center and has completed its first publication. The CLI updates published apps only.
- Microsoft's current CLI update documentation covers free products. Paid products may still need Partner Center.

### Partner Center and Entra setup

1. Register as a Windows app developer in Partner Center and create the Meerkat app. Record the MSI/EXE product ID (GUID).
2. Complete the first submission. On the Packages page, provide the installer URL, x64 architecture, supported languages, and installer parameters. The Tauri NSIS installer uses `/S` for silent installation. Then complete age ratings, the Store listing, and pricing, submit, and wait for the app to be published.
3. Associate your organization's Microsoft Entra ID directory with Partner Center. Associating the directory and adding the app for the first time requires the directory's Global administrator.
4. Register an app in the Entra admin center. Copy the Tenant ID and the Application (client) ID. Create a client secret under Certificates & secrets and save the value immediately.
5. In Partner Center, open Account settings > User management and add the Entra app with the Manager role. This role grants access to the Store submission API. The workflow does not need Microsoft Graph permissions. The CLI requests the `https://api.store.microsoft.com/.default` scope.
6. Find the Seller ID in Partner Center under Account settings > Developer settings or Identifiers.

### The four secrets

Add these in the GitHub repository under Settings > Secrets and variables > Actions:

| Secret | Meaning |
| --- | --- |
| `PARTNER_CENTER_TENANT_ID` | Tenant ID of the Entra directory associated with Partner Center. |
| `PARTNER_CENTER_SELLER_ID` | Partner Center Seller ID, also called the Publisher ID. |
| `PARTNER_CENTER_CLIENT_ID` | Application (client) ID of the Entra app. |
| `PARTNER_CENTER_CLIENT_SECRET` | Client secret value of the Entra app. |

### Workflow inputs

| Input | Required | Meaning |
| --- | --- | --- |
| `version` | No | Version or ref to build. `0.3.0` checks out `meerkat-v0.3.0`. A tag or branch name is used as is. Leave empty to use the ref selected for the run. |
| `product_id` | To publish | Partner Center product ID (GUID) of the MSI/EXE app. |
| `installer_url` | To publish | Public HTTPS URL of the signed installer. The URL must serve only this submission and its bytes must not change. |

### Run the workflow

In the Actions tab, select Publish to Microsoft Store and click Run workflow. You can also use the CLI:

```powershell
gh workflow run store-publish.yml --ref main `
  -f version=0.3.0 `
  -f product_id="<partner-center-product-id>" `
  -f installer_url="https://example.com/meerkat/0.3.0/Meerkat_0.3.0_x64-setup.exe"
```

Upload the installer from this build to `installer_url` first. The workflow prints the local installer SHA-256. Confirm that the URL serves the same file.

### Why this workflow does not use msstore publish

`msstore publish <path>` is the MSIX command. It expects an MSIX or `.msixupload`, or a project the CLI can package. Tauri's Windows artifact is an NSIS EXE, not an MSIX.

The MSI/EXE flow is different. The Store does not accept an installer uploaded by the CLI. It requires a public `packageUrl` in the submission and downloads the installer itself. The commands are `msstore submission get`, `msstore submission update`, and `msstore submission publish`. This workflow uses those three commands.

If Meerkat later produces an MSIX, add a separate step that calls `msstore publish <msix> -id <productId>`.

### Common failures

| Symptom | Cause and fix |
| --- | --- |
| Rejected during certification | The installer or one of its PE files is unsigned, or the certificate chain is not trusted. Sign with a trusted CA certificate and check with `Get-AuthenticodeSignature`. |
| Identity name mismatch | The selected product is not the app reserved in Partner Center, or an MSIX Identity Name does not match the Store identity. For MSI/EXE, confirm that `product_id` is the GUID of the intended app. The CLI cannot create or rename a product. |
| Duplicate version | The same installer version or the same `packageUrl` was already submitted. Raise the installer version, upload the new binary to a new URL, and update `packageUrl`. |
| The Store cannot download the installer | The URL is not public HTTPS, its bytes changed, or it is not a standalone installer. Use a stable, versioned URL. |
| 401 or 403 | The Entra app is not added to Partner Center or lacks the Manager role. Check the four secrets and make sure the client secret has not expired. |
| `No packageUrl field was found` | The first submission is incomplete, or `submission get` returned a different shape. Complete the first publication in Partner Center and inspect `msstore submission get <productId>`. |
| The product is not published | The CLI updates published apps only. Complete the first submission and wait for certification. |
