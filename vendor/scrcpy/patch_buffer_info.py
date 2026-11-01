"""Rebuild scrcpy 3.2 with owned packet buffers for hardware encoder output.

Requires Java and smali/baksmali 2.5.2 on the supplied Java classpath.
Run via uv; no additional Python dependencies or Android SDK are required.
"""

import argparse
import hashlib
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZipFile


UPSTREAM_SHA256 = 'b920e0ea01936bf2482f4ba2fa985c22c13c621999e3d33b45baa5acfc1ea3d0'
METHOD = '.method public writePacket(Ljava/nio/ByteBuffer;Landroid/media/MediaCodec$BufferInfo;)V'
FIX = '''    # Normalize reused vendor buffers to the current BufferInfo range.
    invoke-virtual {p1}, Ljava/nio/ByteBuffer;->clear()Ljava/nio/Buffer;
    iget v0, p2, Landroid/media/MediaCodec$BufferInfo;->offset:I
    iget v1, p2, Landroid/media/MediaCodec$BufferInfo;->size:I
    add-int/2addr v1, v0
    invoke-virtual {p1, v1}, Ljava/nio/ByteBuffer;->limit(I)Ljava/nio/Buffer;
    invoke-virtual {p1, v0}, Ljava/nio/ByteBuffer;->position(I)Ljava/nio/Buffer;

    # Snapshot the codec-owned data before socket I/O can block.
    iget v0, p2, Landroid/media/MediaCodec$BufferInfo;->size:I
    invoke-static {v0}, Ljava/nio/ByteBuffer;->allocate(I)Ljava/nio/ByteBuffer;
    move-result-object v1
    invoke-virtual {v1, p1}, Ljava/nio/ByteBuffer;->put(Ljava/nio/ByteBuffer;)Ljava/nio/ByteBuffer;
    invoke-virtual {v1}, Ljava/nio/ByteBuffer;->flip()Ljava/nio/Buffer;
    move-object p1, v1

'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('upstream', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--smali-classpath', default='/usr/share/java/*')
    parser.add_argument('--java', default='java')
    args = parser.parse_args()

    if hashlib.sha256(args.upstream.read_bytes()).hexdigest() != UPSTREAM_SHA256:
        parser.error('Input must be the unmodified official scrcpy 3.2 server')
    if args.upstream.resolve() == args.output.resolve():
        parser.error('Use a separate output path to preserve the upstream server')

    def smali(tool, *arguments):
        subprocess.run(
            [args.java, '-cp', args.smali_classpath, f'org.jf.{tool}.Main', *map(str, arguments)],
            check=True,
        )

    with tempfile.TemporaryDirectory(prefix='ah2-scrcpy-') as temp:
        work = Path(temp)
        sources = work / 'smali'
        smali('baksmali', 'disassemble', args.upstream.resolve(), '-o', sources)
        streamer = sources / 'com/genymobile/scrcpy/device/Streamer.smali'
        code = streamer.read_text()
        marker = '    .line 86\n    iget-wide v2, p2, Landroid/media/MediaCodec$BufferInfo;->presentationTimeUs:J'
        if code.count(METHOD) != 1 or code.count(marker) != 1:
            raise RuntimeError('Unexpected Streamer bytecode; refusing to patch')
        streamer.write_text(code.replace(marker, FIX + marker))
        dex = work / 'classes.dex'
        smali('smali', 'assemble', sources, '-o', dex)
        rebuilt = work / 'scrcpy-server.jar'
        with ZipFile(args.upstream) as original, ZipFile(rebuilt, 'w') as output:
            for entry in original.infolist():
                output.writestr(entry, dex.read_bytes() if entry.filename == 'classes.dex' else original.read(entry.filename))
        args.output.write_bytes(rebuilt.read_bytes())
    print(f'{hashlib.sha256(args.output.read_bytes()).hexdigest()}  {args.output}')


if __name__ == '__main__':
    main()
