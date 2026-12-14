import type { QueueTask } from "./queue";

declare global {
  interface Env {
    TASK_QUEUE?: Queue<QueueTask>;
    R2_BUCKET?: R2Bucket;
    /** 站点公开访问地址（可选）。未设置时 sitemap/robots 回退到请求来源 origin */
    FRONTEND_URL?: string;
    /** Cloudflare Turnstile 密钥（可选）。设置后游客评论需要人机验证 */
    TURNSTILE_SECRET_KEY?: string;
  }
}

export {};
