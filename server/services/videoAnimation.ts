import ffmpeg from 'fluent-ffmpeg';
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';
import sharp from 'sharp';
import { promises as fs } from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';

ffmpeg.setFfmpegPath(ffmpegInstaller.path);

const OUTPUT_DIR = './outputs/videos';
const TEMP_DIR = './outputs/temp';

async function ensureDirectories() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  await fs.mkdir(TEMP_DIR, { recursive: true });
}

export interface AnimationConfig {
  imageBase64: string;
  description: string;
  duration?: number;
  fps?: number;
  effect?: 'zoom-in' | 'zoom-out' | 'pan-left' | 'pan-right' | 'ken-burns';
}

export interface AnimationResult {
  success: boolean;
  videoBase64?: string;
  videoPath?: string;
  format?: string;
  error?: string;
  message?: string;
}

function parseEffect(description: string): string {
  const desc = description.toLowerCase();
  if (desc.includes('zoom in') || desc.includes('closer')) return 'zoom-in';
  if (desc.includes('zoom out') || desc.includes('wider')) return 'zoom-out';
  if (desc.includes('pan left') || desc.includes('move left')) return 'pan-left';
  if (desc.includes('pan right') || desc.includes('move right')) return 'pan-right';
  return 'ken-burns';
}

export async function createAnimatedVideo(config: AnimationConfig): Promise<AnimationResult> {
  const {
    imageBase64,
    description,
    duration = 5,
    fps = 24,
  } = config;

  const effect = parseEffect(description);
  
  try {
    await ensureDirectories();

    let base64Data = imageBase64;
    if (base64Data.startsWith('data:')) {
      base64Data = base64Data.split(',')[1];
    }

    const imageBuffer = Buffer.from(base64Data, 'base64');
    
    const imageId = randomUUID().slice(0, 8);
    const tempImagePath = path.join(TEMP_DIR, `${imageId}_input.png`);
    const outputVideoPath = path.join(OUTPUT_DIR, `${imageId}_animated.mp4`);

    const metadata = await sharp(imageBuffer).metadata();
    const width = metadata.width || 1024;
    const height = metadata.height || 1024;

    const targetWidth = Math.min(width, 1280);
    const targetHeight = Math.min(height, 720);

    const processedBuffer = await sharp(imageBuffer)
      .resize(targetWidth, targetHeight, { fit: 'cover' })
      .png()
      .toBuffer();

    await fs.writeFile(tempImagePath, processedBuffer);

    const totalFrames = duration * fps;
    let filterComplex: string;

    switch (effect) {
      case 'zoom-in':
        filterComplex = `scale=8000:-1,zoompan=z='min(zoom+0.0015,1.5)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${totalFrames}:s=${targetWidth}x${targetHeight}:fps=${fps}`;
        break;
      case 'zoom-out':
        filterComplex = `scale=8000:-1,zoompan=z='if(lte(zoom,1.0),1.5,max(1.001,zoom-0.0015))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${totalFrames}:s=${targetWidth}x${targetHeight}:fps=${fps}`;
        break;
      case 'pan-left':
        filterComplex = `scale=8000:-1,zoompan=z='1.2':x='(iw-iw/zoom)/2-((iw-iw/zoom)/2)*sin(on/${totalFrames}*PI)':y='ih/2-(ih/zoom/2)':d=${totalFrames}:s=${targetWidth}x${targetHeight}:fps=${fps}`;
        break;
      case 'pan-right':
        filterComplex = `scale=8000:-1,zoompan=z='1.2':x='(iw-iw/zoom)/2+((iw-iw/zoom)/2)*sin(on/${totalFrames}*PI)':y='ih/2-(ih/zoom/2)':d=${totalFrames}:s=${targetWidth}x${targetHeight}:fps=${fps}`;
        break;
      case 'ken-burns':
      default:
        filterComplex = `scale=8000:-1,zoompan=z='min(zoom+0.001,1.3)':x='iw/2-(iw/zoom/2)+sin(on*0.01)*20':y='ih/2-(ih/zoom/2)+cos(on*0.01)*10':d=${totalFrames}:s=${targetWidth}x${targetHeight}:fps=${fps}`;
        break;
    }

    await new Promise<void>((resolve, reject) => {
      ffmpeg(tempImagePath)
        .loop(duration)
        .inputOptions(['-framerate', String(fps)])
        .complexFilter(filterComplex)
        .outputOptions([
          '-c:v', 'libx264',
          '-pix_fmt', 'yuv420p',
          '-preset', 'fast',
          '-crf', '23',
          '-t', String(duration),
          '-movflags', '+faststart'
        ])
        .output(outputVideoPath)
        .on('start', (cmd: string) => {
          console.log('FFmpeg command:', cmd);
        })
        .on('progress', (progress: { percent?: number }) => {
          if (progress.percent) {
            console.log(`Animation progress: ${Math.round(progress.percent)}%`);
          }
        })
        .on('end', () => {
          console.log('Animation complete');
          resolve();
        })
        .on('error', (err: Error) => {
          console.error('FFmpeg error:', err.message);
          reject(err);
        })
        .run();
    });

    const videoBuffer = await fs.readFile(outputVideoPath);
    const videoBase64 = `data:video/mp4;base64,${videoBuffer.toString('base64')}`;

    try {
      await fs.unlink(tempImagePath);
    } catch { }

    return {
      success: true,
      videoBase64,
      videoPath: outputVideoPath,
      format: 'mp4',
      message: `Created ${effect} animation (${duration}s @ ${fps}fps) using procedural effects. For AI-powered animation, consider Replicate or Runway ML APIs.`
    };

  } catch (error: any) {
    console.error('Animation error:', error);
    return {
      success: false,
      error: error.message || 'Failed to create animation'
    };
  }
}

export async function cleanupTempFiles() {
  try {
    const files = await fs.readdir(TEMP_DIR);
    const now = Date.now();
    const maxAge = 60 * 60 * 1000;

    for (const file of files) {
      const filePath = path.join(TEMP_DIR, file);
      const stat = await fs.stat(filePath);
      if (now - stat.mtime.getTime() > maxAge) {
        await fs.unlink(filePath);
      }
    }
  } catch (error) {
    console.error('Cleanup error:', error);
  }
}
