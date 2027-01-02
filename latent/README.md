# TauriTavern 中的 Anima / MiniMax-H3 LATENT 省电本地解码

sanjusss <8220722+sanjusss@users.noreply.github.com> 于 2026-12-29 添加端内解码、文件测试、省电模式和重画检查，2026-12-31 精简为统一省电版并新增 MiniMax-H3-Image（24 通道）支持。插件代码沿用 [Aladdin Free Public License v9](../LICENSE)。

## 安装与使用

1. 在 TauriTavern 扩展管理中安装 `https://github.com/sanjusss/st-chatu8`，重新加载。若已装同名上游版本，先备份配置，确认安装来源为这个 fork。不要同时启用两个副本。
2. 打开「文生图设置」→「RunningHub」→ 底部「LATENT 本地解码测试（Anima / MiniMax-H3）」。可用「选择 .latent 测试」离线预览 16 通道（Anima）或 24 通道（MiniMax-H3）本地文件。测试只在设备上解码，不调用 RunningHub，不写入聊天或图片缓存。
3. 准备云端工作流并在「工作流」区快捷绑定：
   - **Anima**：下载 [anima-runninghub.json](anima-runninghub.json) 导入 RunningHub 画布，确认模型与 CLIP 可用，运行一次并保存复制工作流 ID。在插件「工作流」区点「配置 Anima LATENT」填入 ID（自动建好 `Anima LATENT` 配置档案）。
   - **MiniMax-H3-Image**：下载 [h3-runninghub.json](h3-runninghub.json) 导入 RunningHub 画布（#4 底模 + 可选 #12–#14 公共 NSFW LoRA + #3 CLIP + #7 `MiniMaxH3ImageConditioning` 无 VAE + #8 `KSampler` + #11 `SaveLatent`），运行一次并保存复制工作流 ID。在插件「工作流」区点「配置 MiniMax-H3 LATENT」填入 ID（自动建好 `MiniMax-H3 LATENT` 配置档案，并自动禁用质量预设、隔离固定提示词）。
4. 在插件的 RunningHub 页面填写国际站 API Key（未填时 API 设置区自动展开），将「主要设置」的生图渠道设为 `RunningHub`。
5. 按平常方式触发生图。插件根据下载到的 `.latent` 通道数自动选择解码器（16 通道用 `anima-mobile.onnx`，24 通道用 `h3-mobile.onnx`），全程使用省电分块解码，无需手动切换解码器。开启「转为 JPEG 保存」时直接从像素导出 JPEG。

### 双模型切换说明

- **Anima 档（`Anima LATENT`）**：目标尺寸 `1024×1024`、步数 `20`、CFG `4`、按需启用正面质量预设与固定提示词，搭配 Anima 世界书。
- **MiniMax-H3 档（`MiniMax-H3 LATENT`）**：目标尺寸保持 `1024×1024`（插件检测到 `MiniMaxH3ImageConditioning` + `SaveLatent` 时自动按 2 倍画布向云端提交 `2048×2048` 4 MP，本机 8× 解码直接输出 `1024×1024`）、步数 `6`、CFG `1`、正面/负面质量预设自动禁用、固定提示词自动切到独立空预设，搭配 MiniMax-H3 世界书。
- 切换顶部「配置档案」→「当前配置」时会自动保存切换前的改动，并一次性同步切换工作流、工作流 ID、生成参数、质量预设和固定提示词；只需再同步切换酒馆全局世界书即可。

内置 [anima-api.json](anima-api.json) 与 [h3-api.json](h3-api.json) 均对应 #7 正面条件、#8 采样、#11 `SaveLatent`。自建工作流若改动了节点编号，请按实际导出的 API JSON 修改模板。普通 PNG、ZIP 和视频工作流不需要这两份预设。

## 重新生成与种子校验

「RunningHub」→「生成参数」中的种子设为 `-1` 时，插件为每次新任务生成随机整数并提交给 #8 `KSampler`。填入 `0` 或其他非负整数可固定种子。只有一个 `SaveLatent` 且直接连接 `KSampler` 时，插件也会覆盖模板中的数字种子，同时保留上游种子节点连线。

如果重画结果完全相同，在插件「日志」中比较两次任务的 **提交 #8.seed**、**文件种子** 与 **LATENT 指纹**。

## 省电解码与适用范围

- 插件已移除体积较大的原版 `taew2_1.onnx`，统一使用轻量的省电单图解码模型：
  - `anima-mobile.onnx`（约 540 KiB）：解码 Anima 单张 16 通道 LATENT（`[1,16,1,H,W]` 或 `[1,16,H,W]`），输出 8× 尺寸。
  - `h3-mobile.onnx`（约 1 MiB）：解码 MiniMax-H3-Image 单张 24 通道 LATENT（`[1,24,1,H,W]` 或 `[1,24,H,W]`），直接按 8× 输出（云端 4 MP `2048×2048` → `128×128×24` → 本机输出 `1024×1024`）。
- 两种模型均支持 F32 / F16 / BF16，每边潜空间上限 256（输出每边最多 2048 像素），单文件上限 16 MiB，不支持视频、多图批次或加密包。
- 每块计算后短暂休息（最长 1 秒），连续解码间隔约 2 秒；允许后台解码。
- 需要支持 WebAssembly SIMD 的 WebView。解码使用单线程分块处理，多项任务依次排队解码。

## 资源来源与复验

以下步骤只供维护者重新生成资源，使用插件无需安装 Python、Node.js 或单独的解码服务。

- Anima 省电模型 `anima-mobile.onnx` 由 [TAEW2.1](https://github.com/madebyollin/taehv)（[MIT 许可证](TAEHV-LICENSE.txt)）蒸馏而来，归一化采用 [Qwen Image VAE 通道参数](https://huggingface.co/Qwen/Qwen-Image/blob/75e0b4be04f60ec59a75f475837eced720f823b6/vae/config.json)。运行 `python3 distill_mobile.py /path/to/taehv /tmp/anima_student.safetensors` 后执行 `python3 export_taew.py --target anima /tmp/anima_student.safetensors`。
- MiniMax-H3 省电模型 `h3-mobile.onnx` 由 [TAEH3](https://github.com/madebyollin/taehv)（MIT 许可证，16× 输出经 2× 区域下采样为 8× 目标）蒸馏而来。ComfyUI `SaveLatent` 保存的 MiniMax-H3 张量已处于归一化潜空间，无需再减均值除方差。运行 `python3 distill_h3_mobile.py /path/to/taehv /tmp/h3_student.safetensors` 后执行 `python3 export_taew.py --target h3 /tmp/h3_student.safetensors`。
- [ONNX Runtime Web 1.31.1](https://www.npmjs.com/package/onnxruntime-web/v/1.31.1) 的 `dist/ort.wasm.bundle.min.mjs` 以 `vendor/ort.js` 提供，配套 `dist/ort-wasm-simd-threaded.wasm`。见 [MIT 许可证](vendor/ONNXRuntime-LICENSE.txt) 和 [第三方声明](vendor/ONNXRuntime-ThirdPartyNotices.txt)。
- 在插件根目录用 Node.js 22.7+ 执行 `node --test tests/runninghub-latent.test.mjs`。
