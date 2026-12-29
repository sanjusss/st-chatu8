# TauriTavern 中的 Anima LATENT 解码

sanjusss <8220722+sanjusss@users.noreply.github.com> 于 2026-12-29 添加端内解码、文件测试、省电模式和重画检查。插件代码沿用 [Aladdin Free Public License v9](../LICENSE)。

## 安装与使用

1. 在 TauriTavern 扩展管理中安装 `https://github.com/sanjusss/st-chatu8`，重新加载。若已装同名上游版本，先备份配置，确认安装来源为这个 fork。不要同时启用两个副本。
2. 打开「文生图设置」→「RunningHub」→「Anima · LATENT 本地解码」。用「选择 .latent 测试」预览本地文件。测试只在设备上解码，不调用 RunningHub，不写入聊天或图片缓存。
3. 已有本项目的 Anima 测试工作流时可直接使用它的 ID。新建时，下载 [anima-runninghub.json](anima-runninghub.json)，导入 RunningHub 的 ComfyUI 画布，确认 Anima 模型和 CLIP 可用，保存并复制工作流 ID。#8 KSampler 连接 #11 SaveLatent，输出为未加密的 `.latent` 文件。
4. 在插件的 RunningHub 页面填写自己的国际站 API Key。点击「添加 Anima LATENT 预设」，输入工作流 ID。插件会选中相应的文生图预设。将「主要设置」的模式设为 RunningHub 并保存。
5. 按平常方式触发生图。云端任务完成后，任务列表显示本机解码进度。插件默认输出 PNG 并交给已有的显示和缓存流程。开启转 JPEG 储存时直接输出 JPEG，省去中间的 PNG 转换。

内置 [API 模板](anima-api.json) 对应 #6 负面提示词、#7 正面提示词、#8 种子、#9 宽高和 #11 保存潜空间。自建工作流如果改过节点编号，请按实际导出的 API JSON 修改模板。普通 PNG、ZIP 和视频工作流不需要这份预设。

## 重新生成

在聊天里手动重画会提交新的 RunningHub 任务，可能产生费用。重新打开聊天会优先读取已保存的图片。用「选择 .latent 测试」反复打开同一文件时，同一解码模式下图片应当相同。

「RunningHub」→「生成参数」中的种子设为 `-1` 时，插件为每次新任务生成随机整数，并通过 [nodeInfoList](https://www.runninghub.ai/runninghub-api-doc-en/doc-8287464) 提交给 #8 KSampler。画布上的 `42 / fixed` 是示例值。填入 `0` 或其他非负整数可固定种子。只有一个 SaveLatent 且直接连接 KSampler 时，插件也会为导出模板中的数字种子提交当前设置，保留上游种子节点的连线。

如果重画结果完全相同，在插件「日志」中比较两次任务。

- **提交 #8.seed** 显示本次实际发送的数字。如果主设置为 `-1`，日志却显示固定种子，请检查提示词预设绑定的参数和触发器。
- **文件种子** 取自返回文件中对应采样节点的 API 元数据。没有该记录时显示「未记录」，无法据此判断云端使用的种子。
- **LATENT 指纹** 只比较尺寸和采样张量，忽略提示词等文件元数据。连续两次解码输入相同，或文件种子与提交值不符时，插件会提示并记录，不会自动重提交。缺少 Web Crypto 的环境可能无法计算指纹。

## 解码模式

「自动」在 iPhone 和 iPad 上选择「省电」，其余设备选择「画质优先」。也可以手动选择，设置同时用于本地文件测试和 RunningHub 返回的 LATENT。

- **省电**使用约 540 KiB 的单图模型，减少计算量。每块计算后会短暂休息，最长 1 秒。连续解码时，两张图之间留出约 2 秒间隔。输出尺寸不变，细节可能更柔和。
- **画质优先**使用 3.2.8 版的 [TAEW2.1](https://github.com/madebyollin/taehv) 解码器。手机连续解码时负载较高。

两种模式都允许后台解码。切走应用或锁屏时，插件不会主动暂停当前任务或队列。iOS 可能限制或挂起应用，恢复后才能继续运行。如果系统终止了进程，内存里的队列会丢失。

生图完成提示和日志会单列「本机解码含排队」用时，不含云端生成和下载。也可以用「选择 .latent 测试」打开同一份文件，比较不同模式。测试成功后显示尺寸和从选取文件到预览完成的耗时。

## 适用范围

- 两种模式输出的宽高都是潜空间宽高的 8 倍。细节、色彩可能与完整的 Qwen Image VAE 有差异。
- 支持 Anima 的单张 16 通道 ComfyUI LATENT，形状为 `[1,16,1,H,W]` 或 `[1,16,H,W]`，数据类型为 F32、F16 或 BF16。每边输出上限 2048，文件上限 16 MiB。不要用于视频、多图批次或加密包。
- 文件可能包含原始提示词。插件用采样张量解码，并在可用时读取对应采样器的种子做核对。常规生图仍会将提示词发给 RunningHub。
- 需要支持 WebAssembly SIMD 的 WebView。两个模型和运行库共约 30 MiB，随插件安装，每次只加载所选模型。解码使用单线程、分块处理，多项任务会依次解码。低性能设备可能需要数分钟。不能创建模块 Worker 时会在页面内逐块计算，界面可能短暂卡顿。

## 资源来源与复验

以下步骤只供维护者重新生成资源，使用插件无需安装 Python、Node.js 或单独的解码服务。

- [TAEW2.1 原始权重](https://github.com/madebyollin/taehv/blob/9055eee0391548d1787938d040a161cbe396bf98/safetensors/taew2_1.safetensors) 依照 [MIT 许可证](TAEHV-LICENSE.txt) 分发。导出脚本保留单图解码所需的时序上下文，使用 [Qwen Image VAE 的通道参数](https://huggingface.co/Qwen/Qwen-Image/blob/75e0b4be04f60ec59a75f475837eced720f823b6/vae/config.json) 做归一化。使用 numpy、safetensors 和 onnx，在此目录执行 `python3 export_taew.py /path/to/taew2_1.safetensors` 可生成 `taew2_1.onnx`。
- 省电模型 `anima-mobile.onnx` 由 TAEW2.1 蒸馏而来，训练数据全部为程序合成的张量、色块与纹理。复验需另装 PyTorch（开发时用 2.16.0 CPU 版）和 tqdm。将上述权重与同版本的 [taehv.py](https://github.com/madebyollin/taehv/blob/9055eee0391548d1787938d040a161cbe396bf98/taehv.py) 放在同一个目录。在本目录执行 `python3 distill_mobile.py /path/to/taehv /tmp/student.safetensors`，再执行 `python3 export_taew.py --mobile /tmp/student.safetensors`。不同硬件和库版本可能产生数值差异。
- [ONNX Runtime Web 1.31.1](https://www.npmjs.com/package/onnxruntime-web/v/1.31.1) 的 `dist/ort.wasm.bundle.min.mjs` 以 `vendor/ort.js` 提供，配套 `dist/ort-wasm-simd-threaded.wasm`。见 [MIT 许可证](vendor/ONNXRuntime-LICENSE.txt) 和 [第三方声明](vendor/ONNXRuntime-ThirdPartyNotices.txt)。
- 在插件根目录用 Node.js 22.7+ 执行 `node --test tests/runninghub-latent.test.mjs`，测试不依赖真实聊天内容、API Key 或远程服务。
