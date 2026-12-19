/* 两级路径入口：Vercel 边缘只把 /api/mb/* 的一级路径交给 catch-all，
   两级路径经 vercel.json 的 rewrite 统一改写到本文件（?__p=a/b），
   由处理函数按 __p 还原真实路由。这样一个文件覆盖全部两级接口，
   不会因为函数数量超限导致部署失败。 */
export { default } from "../../memory-box/api/[...route].js";
