// Презентация лежит в public/pitch; сервер отдаёт её только по полному имени файла, поэтому /pitch и /pitch/ ведём туда сразу, до загрузки приложения
if (/^\/pitch\/?$/.test(location.pathname)) location.replace('/pitch/index.html' + location.hash)
