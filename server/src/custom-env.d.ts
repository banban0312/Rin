import type { QueueTask } from "./queue";

declare global {
  interface Env {
    TASK_QUEUE?: Queue<QueueTask>;
    R2_BUCKET?: R2Bucket;
    /** 独立媒体暂存 R2 桶（可选）。未设置时媒体库回退使用 R2_BUCKET */
    MEDIA_R2_BUCKET?: R2Bucket;
    /** 独立媒体桶的公开访问域名（如 https://pub-xxxx.r2.dev，可选） */
    MEDIA_PUBLIC_HOST?: string;
    /** 站点公开访问地址（可选）。未设置时 sitemap/robots 回退到请求来源 origin */
    FRONTEND_URL?: string;
    /** Cloudflare Turnstile 密钥（可选）。设置后游客评论需要人机验证 */
    TURNSTILE_SECRET_KEY?: string;
  }
}

export {};
