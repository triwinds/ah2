# scrcpy server

基于 [scrcpy v3.2](https://github.com/Genymobile/scrcpy/releases/tag/v3.2)，协议版本仍为 `VERSION` 中的 `3.2`。

本目录的 server 带有一个兼容性补丁：发送编码数据前，使用当前
`MediaCodec.BufferInfo.offset/size` 取出完整数据，并复制为独立的 `ByteBuffer`。
Redroid 的 `OMX.redroid.h264.encoder` 输出缓冲区存在复用问题；直接将编码器缓冲区
用于阻塞式 socket 写入时，可发生帧数据被覆盖、关键帧被截断，切换到 60 FPS 后出现花屏。
独立快照使网络写入期间的数据保持不变。
修复保留 VA-API 硬件编码，不需要修改 Redroid 镜像。

源码补丁见 [patches/buffer-info.patch](patches/buffer-info.patch)。升级 scrcpy 时需要保留此修复。

也可直接从官方 v3.2 server 重建本目录的 JAR，无需 Android SDK：安装 Java 和
[smali/baksmali 2.5.2](https://github.com/JesusFreke/smali)，然后在仓库根目录执行：

```sh
uv run --no-sync python vendor/scrcpy/patch_buffer_info.py \
  /path/to/official-scrcpy-server-v3.2 vendor/scrcpy/scrcpy-server.jar \
  --smali-classpath '/usr/share/java/*'
```

脚本检查官方输入文件的 SHA-256，仅修改 `Streamer.writePacket` 的数据范围及快照处理。
验证包括 Redroid 上 15/60 FPS 连续编码、周期关键帧和 FFmpeg 完整解码。
