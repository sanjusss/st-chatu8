# TauriTavern 中的 Anima LATENT 解码

sanjusss <8220722+sanjusss@users.noreply.github.com> 于 2026-12-29 添加此功能。插件代码沿用 [Aladdin Free Public License v9](../LICENSE)。

## 安装与使用

1. 在 TauriTavern 扩展管理中安装 `https://github.com/sanjusss/st-chatu8`，重新加载。若已装同名上游版本，先备份配置，确认安装来源为这个 fork。不要同时启用两个副本。
2. 打开「文生图设置」→「RunningHub」→「Anima · LATENT 本地解码」。用「选择 .latent 测试」预览本地文件。测试只在设备上解码，不调用 RunningHub，不写入聊天或图片缓存。
3. 已有本项目的 Anima 测试工作流时可直接使用它的 ID。新建时，下载 [anima-runninghub.json](anima-runninghub.json)，导入 RunningHub 的 ComfyUI 画布，确认 Anima 模型和 CLIP 可用，保存并复制工作流 ID。#8 KSampler 连接 #11 SaveLatent，输出为未加密的 `.latent` 文件。
4. 在插件的 RunningHub 页面填写自己的国际站 API Key。点击「添加 Anima LATENT 预设」，输入工作流 ID。插件会选中相应的文生图预设。将「主要设置」的模式设为 RunningHub 并保存。
5. 按平常方式触发生图。云端任务完成后，任务列表显示本机解码进度。插件将 PNG 交给已有的显示和缓存流程，开启转 JPEG 储存时仍会转换。

内置 [API 模板](anima-api.json) 对应 #6 负面提示词、#7 正面提示词、#8 种子、#9 宽高和 #11 保存潜空间。自建工作流如果改过节点编号，请按实际导出的 API JSON 修改模板。普通 PNG、ZIP 和视频工作流不需要这份预设。

## 适用范围

- 使用 [TAEW2.1](https://github.com/madebyollin/taehv) 的轻量解码器。输出宽高是潜空间宽高的 8 倍。细节、色彩可能与完整的 Qwen Image VAE 有差异。
- 支持 Anima 的单张 16 通道 ComfyUI LATENT，形状为 `[1,16,1,H,W]` 或 `[1,16,H,W]`，数据类型为 F32、F16 或 BF16。每边输出上限 2048，文件上限 16 MiB。不要用于视频、多图批次或加密包。
- 文件本身可含原始提示词。插件只读取张量用于解码。常规生图仍会将提示词发给 RunningHub。
- 需要支持 WebAssembly SIMD 的 WebView。模型和运行库约 29 MiB，随插件安装，按需加载。解码使用单线程、分块处理，多项任务会依次解码。低性能设备可能需要数分钟。不能创建模块 Worker 时会在页面内逐块计算，界面可能短暂卡顿。

## 资源来源与复验

以下步骤只供维护者重新生成资源，使用插件无需安装 Python、Node.js 或单独的解码服务。

- [TAEW2.1 原始权重](https://github.com/madebyollin/taehv/blob/9055eee0391548d1787938d040a161cbe396bf98/safetensors/taew2_1.safetensors) 依照 [MIT 许可证](TAEHV-LICENSE.txt) 分发。导出脚本保留单图解码所需的时序上下文，使用 [Qwen Image VAE 的通道参数](https://huggingface.co/Qwen/Qwen-Image/blob/75e0b4be04f60ec59a75f475837eced720f823b6/vae/config.json) 做归一化。使用 numpy、safetensors 和 onnx，在此目录执行 `python3 export_taew.py /path/to/taew2_1.safetensors` 可生成 `taew2_1.onnx`。
- [ONNX Runtime Web 1.31.1](https://www.npmjs.com/package/onnxruntime-web/v/1.31.1) 的 `dist/ort.wasm.bundle.min.mjs` 以 `vendor/ort.js` 提供，配套 `dist/ort-wasm-simd-threaded.wasm`。见 [MIT 许可证](vendor/ONNXRuntime-LICENSE.txt) 和 [第三方声明](vendor/ONNXRuntime-ThirdPartyNotices.txt)。
- 在插件根目录用 Node.js 22.7+ 执行 `node --test tests/runninghub-latent.test.mjs`，测试不依赖真实聊天内容、API Key 或远程服务。
