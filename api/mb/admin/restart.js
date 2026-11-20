/* 显式路由补丁：Vercel 只把 /api/mb/* 的一级路径交给 catch-all，
   两级路径（如 /api/mb/chat/summary）在边缘直接 404。这里逐条补上，
   仍复用同一处理函数，路由由请求路径解析。 */
export { default } from "../../../memory-box/api/[...route].js";
