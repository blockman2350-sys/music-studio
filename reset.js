module.exports = {
  run: [
    {
      method: "fs.rm",
      params: {
        path: "runtime"
      }
    },
    {
      method: "fs.rm",
      params: {
        path: "models"
      }
    },
    {
      method: "fs.rm",
      params: {
        path: "outputs"
      }
    }
  ]
}
