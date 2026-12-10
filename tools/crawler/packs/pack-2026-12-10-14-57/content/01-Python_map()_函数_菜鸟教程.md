# Python map() 函数 | 菜鸟教程

> 来源：https://www.runoob.com/python/python-func-map.html
> 抓取时间：2026-12-10T14:57:42.845Z

Python map() 函数 | 菜鸟教程




  -
  -



  -
  -




-

-




-








# 菜鸟教程 -- 学的不仅是技术，更是梦想！ (/)























        - Vue3 教程  (/vue3/vue3-tutorial.html)

        - Vue2 教程  (/vue/vue-tutorial.html)




        - Bootstrap3  (/bootstrap/bootstrap-tutorial.html)

        - Bootstrap4  (/bootstrap4/bootstrap4-tutorial.html)

        - Bootstrap5  (/bootstrap5/bootstrap5-tutorial.html)




        - 机器学习  (/ml/ml-tutorial.html)

        - PyTorch  (/pytorch/pytorch-tutorial.html)

        - TensorFlow  (/tensorflow/tensorflow-tutorial.html)

        - Sklearn  (/sklearn/sklearn-tutorial.html)

        - NLP  (/nlp/nlp-tutorial.html)

        - AI Agent  (/ai-agent/ai-agent-tutorial.html)

        - Ollama  (/ollama/ollama-tutorial.html)

        - Coding Plan  (/claude-code/coding-plan.html)













	Python 基础教程






			Python 基础教程			 (/python/python-tutorial.html)

			Python 简介			 (/python/python-intro.html)

			Python 环境搭建			 (/python/python-install.html)
			 Python 中文编码  (python-chinese-encoding.html)
 Python VS Code  (python2-vscode-setup.html)
			Python 基础语法			 (/python/python-basic-syntax.html)

			Python 变量类型			 (/python/python-variable-types.html)

			Python 运算符			 (/python/python-operators.html)

			Python 条件语句			 (/python/python-if-statement.html)

			Python 循环语句			 (/python/python-loops.html)

			Python While 循环语句			 (/python/python-while-loop.html)

			Python for 循环语句			 (/python/python-for-loop.html)

			Python 循环嵌套			 (/python/python-nested-loops.html)

			Python break 语句			 (/python/python-break-statement.html)

			Python continue  语句			 (/python/python-continue-statement.html)

			Python pass 语句			 (/python/python-pass-statement.html)

			Python Number(数字)			 (/python/python-numbers.html)

			Python 字符串			 (/python/python-strings.html)

			Python 列表(List)			 (/python/python-lists.html)

			Python 元组			 (/python/python-tuples.html)

			Python 字典(Dictionary)			 (/python/python-dictionary.html)

			Python 日期和时间			 (/python/python-date-time.html)

			Python 函数			 (/python/python-functions.html)

			Python 模块			 (/python/python-modules.html)

			Python 文件I/O			 (/python/python-files-io.html)
			Python File 方法 (file-methods.html)
			Python 异常处理			 (/python/python-exceptions.html)
			Python OS 文件/目录方法 (os-file-methods.html)
Python 内置函数 (python-built-in-functions.html)

## Python 高级教程

			Python 面向对象			 (/python/python-object.html)

			Python 正则表达式			 (/python/python-reg-expressions.html)

			Python CGI 编程			 (/python/python-cgi.html)

			Python MySQL			 (/python/python-mysql.html)
			 Python 网络编程  (python-socket.html)
			Python SMTP			 (/python/python-email.html)

			Python 多线程			 (/python/python-multithreading.html)

			Python XML 解析			 (/python/python-xml.html)

			Python GUI 编程(Tkinter)			 (/python/python-gui-tkinter.html)

			Python2.x 与 3​​.x 版本区别			 (/python/python-2x-3x.html)

			Python IDE			 (/python/python-ide.html)

			Python JSON			 (/python/python-json.html)
			Python AI 绘画			 (/python3/python-ai-draw.html)
			Python 100例			 (/python/python-100-examples.html)
			 Python 测验  (/quiz/python-quiz.html)











			  Python reduce() 函数 (https://www.runoob.com/python/python-func-reduce.html)

			 Python frozenset() 函数 (https://www.runoob.com/python/python-func-frozenset.html)








# Python map() 函数

[图片: Python 内置函数] Python 内置函数 (python-built-in-functions.html)



## 描述

map() 会根据提供的函数对指定序列做映射。

第一个参数 function 以参数序列中的每一个元素调用 function 函数，返回包含每次 function 函数返回值的新列表。



## 语法

map() 函数语法：


map(function, iterable, ...)


## 参数


- function -- 函数

- iterable -- 一个或多个序列



## 返回值


Python 2.x 返回列表。

Python 3.x 返回迭代器。


## 实例

以下实例展示了 map() 的使用方法：




## Python2.x 实例



>>> def square&#40;x&#41; :            # 计算平方数
...     return x ** 2
...
>>> map&#40;square, &#91;1,2,3,4,5&#93;&#41;   # 计算列表各个元素的平方
&#91;1, 4, 9, 16, 25&#93;
>>> map&#40;lambda x: x ** 2, &#91;1, 2, 3, 4, 5&#93;&#41;  # 使用 lambda 匿名函数
&#91;1, 4, 9, 16, 25&#93;

# 提供了两个列表，对相同位置的列表数据进行相加
>>> map&#40;lambda x, y: x + y, &#91;1, 3, 5, 7, 9&#93;, &#91;2, 4, 6, 8, 10&#93;&#41;
&#91;3, 7, 11, 15, 19&#93;






## Python3.x 实例



>>> def square&#40;x&#41; :         # 计算平方数
...     return x ** 2
...
>>> map&#40;square, &#91;1,2,3,4,5&#93;&#41;    # 计算列表各个元素的平方
<map object at 0x100d3d550>     # 返回迭代器
>>> list&#40;map&#40;square, &#91;1,2,3,4,5&#93;&#41;&#41;   # 使用 list() 转换为列表
&#91;1, 4, 9, 16, 25&#93;
>>> list&#40;map&#40;lambda x: x ** 2, &#91;1, 2, 3, 4, 5&#93;&#41;&#41;   # 使用 lambda 匿名函数
&#91;1, 4, 9, 16, 25&#93;
>>>




[图片: Python 内置函数] Python 内置函数 (python-built-in-functions.html)










	  AI 思考中...




			  Python reduce() 函数 (https://www.runoob.com/python/python-func-reduce.html)

			 Python frozenset() 函数 (https://www.runoob.com/python/python-func-frozenset.html)










		

- 




## 
    
				


    6  篇笔记
	  写笔记






	
		- #0   刘同学
  thr***kiss@163.com

 133

如果函数有多个参数, 但每个参数的序列元素数量不一样, 会根据最少元素的序列进行：



>>> listx = [1,2,3,4,5,6,7]       # 7 个元素
>>> listy = [2,3,4,5,6,7]         # 6 个元素 
>>> listz = [100,100,100,100]     # 4 个元素
>>> list_result = map(lambda x,y,z : x**2 + y + z,listx, listy, listz)
>>> print(list(list_result))
[103, 107, 113, 121]

明显可以看出是由于 lambda 中的 z 参数,实际是使用了 listz, 而 listz 里面只有 4 个元素, 所以即使 listx 有 7 个元素, listy 有 6 个元素,也不会继续执行了，只执行了 4 个元素的的计算。


刘同学 (javascript:;)   刘同学
  thr***kiss@163.com

9年前 (2018-01-17)

- #0   刘同学
  thr***kiss@163.com

 42


#!/usr/bin/python
# -*- coding: UTF-8 -*-

'''
字典用法扩展: 用字典映射简单的switch case 语句
其他语言中有switch case用法,但是python中没有,不过可以用字典映射来代替
如下:
------------------伪代码分割线------------------
# 功能:实现输入数字0-7,打印出相应的英文星期几
day = 0

swhitc (day):
{
    case 0:
    dayName = 'Monday'
    break

    case 1:
    dayName = 'Tuesday'
    break

    case 2:
    dayName = 'Wednesday'
    break

    case 3:
    dayName = 'Thursday'
    break

    case 4:
    dayName = 'Friday'
    break

    case 5:
    dayName = 'Saturday'
    break

    case 6:
    dayName = 'Sunday'
    break

    default:
    dayName = 'Unknow'
}
------------------伪代码分割线------------------
'''

'''
# -----简单的字典映射switch case-----
# 可用字典映射来实现以上代码的 switch case 功能

day = 1

likeswitch = {
    0 : 'Monday',
    1 : 'Tuesday',
    2 : 'Wednesday'
    3 : 'Thursday'
    4 : 'Friday'
    5 : 'Saturday'
    6 : 'Sunday'
}

# 这里是用get()方法,是为了在字典中如果没有找到key时,就返回'Unknow',
# 相当于switch case 中的default
day_name = likeswitch.get(day,'Unknow')  #这里用到了字典中的get()方法.

print(day_name)
# 运行结果:Tuesday
# -----简单的字典映射switch case-----
'''

# -----字典映射复杂的switch case----
# switch中,case下面可以写代码块,其实Python的字典也可以.

print('请输入您想翻译星期几:')
userinput = input("输入星期几(如星期一)：")     #输入 '星期一'
#userinput = raw_input("输入星期几(如星期一)：")    # Python2.x

def translateMonday():
    return 'Monday'

def translateTuesday():
    return 'Tuesday'

def translateWednesday():
    return 'Wednesday'

def translateThursday():
    return 'Thursday'

def translateFriday():
    return 'Friday'

def translateSaturday():
    return 'Saturday'

def translateSunday():
    return 'Sunday'

def unknow():
    return '请输入正确的信息'

# 从这里可以得出,字典的value也可以是函数.
# value的值,直接写函数名
# 这里的key是字符串,value是函数
chineseName = {
    '星期一': translateMonday,
    '星期二': translateTuesday,
    '星期三': translateWednesday,
    '星期四': translateThursday,
    '星期五': translateFriday,
    '星期六': translateSaturday,
    '星期日': translateSunday
}

# 注意这里的第二个参数也必须是一个函数,否则会报错的.
# get()方法后面还有一个()
englishName = chineseName.get(userinput,unknow)()

print(englishName)


# 输入信息: 星期一
# 输出结果: Monday
# 扩展了字典中 key和value的知识点,value可以是函数,那么就可以用这样的方法来实现比较复杂的业务逻辑了.
# 完美代替了switch case刘同学 (javascript:;)   刘同学
  thr***kiss@163.com

9年前 (2018-01-19)

- #0   冷面做的梦
  675***721@qq.com

 28

除了计算幂函数，还可利用 map 函数的映射功能完成其他任务，例如规范名字格式：


#!/usr/bin/python
# -*- coding: UTF-8 -*-


name_list={'tony','cHarLIE','rachAEl'}
def format_name(s):
    ss=s[0:1].upper()+s[1:].lower();
    return ss;
print (list(map(format_name,name_list)))

type(name_list)冷面做的梦 (javascript:;)   冷面做的梦
  675***721@qq.com

9年前 (2018-05-22)

- #0   toil and moil
  m18***299926@163.com

 38

filter (/python/python-func-filter.html) 是通过生成 True 和 False 组成的迭代器将可迭代对象中不符合条件的元素过滤掉；而 map (/python/python-func-map.html) 返回的则是 True 和 False 组成的迭代器。




>>> res1 = map(lambda n: n > 5, range(10))
>>> lt1 = list(res1)
>>> print(lt1)
[False, False, False, False, False, False, True, True, True, True]

>>> res2 = filter(lambda n: n > 5, range(10))
>>> lt = list(res2)
>>> print(lt) 
[6, 7, 8, 9]
toil and moil (/note/34185)   toil and moil
  m18***299926@163.com

8年前 (2018-08-19)

- #0   bna
  128***6613@qq.com
   参考地址 (https://blog.csdn.net/qq_42707449/article/details/81122741)

 33

python 中二维数组的转置


如果 zip(*array) 不经过 x,y,z=zip(*array); 拆分成 x,y,z 三个变量，那么 [[1,4,7],[2,5,8],[3,6,9]]; 被 zip(*array) 之后的结果恰好是 [(1, 2, 3), (4, 5, 6), (7, 8, 9)]，刚好形成一个转置的关系。这对于所有 array=[[1,2,3],[4,5,6],[7,8,9]]; 的二维数组都是一样的。





当然 [(1, 2, 3), (4, 5, 6), (7, 8, 9)] 还不是我们需要的最后的结果。


因为只是一个存放 tuple 的 list，我们要保持原来 list 是存 list 的一致性，所以要应用到上方的 map 函数。


因此对于一个数组的转置，代码如下：



>>> array = [[1, 4], [2, 5], [3, 6]];
>>> map(list, zip(*array));
[[1, 2, 3], [4, 5, 6]]

其他实例：

>>> list(zip([1, 3, 5, 7, 9], [2, 4, 6, 8, 10]))
[(1, 2), (3, 4), (5, 6), (7, 8), (9, 10)]
>>> list(map(lambda x,y : [x,y], [1,3,5,7,9], [2,4,6,8,10]))
[[1, 2], [3, 4], [5, 6], [7, 8], [9, 10]]bna (javascript:;)   bna
  128***6613@qq.com
   参考地址 (https://blog.csdn.net/qq_42707449/article/details/81122741)

8年前 (2018-10-09)

- #0   Freddie
  819***946@qq.com
   参考地址 (https://www.runoob.com/note/34185)

 25

楼上 @toil and moil (#comment-34185) 说的不全对，他的操作中，map 会返回 True 和 False 组成的迭代器的原因在于 lambda 自定义函数的性质:


>>> r=lambda x:x>=0
>>> r(1)
TrueFreddie (javascript:;)   Freddie
  819***946@qq.com
   参考地址 (https://www.runoob.com/note/34185)

6年前 (2020-08-01)

	
	




 
		 

###  点我分享笔记

	


		
	




- 
- 














    
        
        
              分类导航 (javascript:void(0);)


    
        
        
            -  Python / 数据科学 (javascript:void(0);)- Python 教程 (https://www.runoob.com/python3/python3-tutorial.html)
- Python2.x 教程 (https://www.runoob.com/python/python-tutorial.html)
- FastAPI 教程 (https://www.runoob.com/fastapi/fastapi-tutorial.html)
- Flask 教程 (https://www.runoob.com/flask/flask-tutorial.html)
- Django 教程 (https://www.runoob.com/django/django-tutorial.html)
- NumPy 教程 (https://www.runoob.com/numpy/numpy-tutorial.html)
- Pandas 教程 (https://www.runoob.com/pandas/pandas-tutorial.html)
- SciPy 教程 (https://www.runoob.com/scipy/scipy-tutorial.html)
- SymPy 教程 (https://www.runoob.com/sympy/sympy-tutorial.html)
- RDKit 教程 (https://www.runoob.com/rdkit/rdkit-tutorial.html)
- Matplotlib 教程 (https://www.runoob.com/matplotlib/matplotlib-tutorial.html)
- Dash 教程 (https://www.runoob.com/dash/dash-tutorial.html)
- Jupyter Notebook 教程 (https://www.runoob.com/jupyter-notebook/jupyter-notebook-tutorial.html)
- Pillow 教程 (https://www.runoob.com/pillow/pillow-tutorial.html)
- 量化交易 (https://www.runoob.com/qt/qt-tutorial.html)
- R 教程 (https://www.runoob.com/r/r-tutorial.html)
- Julia 教程 (https://www.runoob.com/julia/julia-tutorial.html)

-  AI / 智能开发 (javascript:void(0);)- AI Agent（智能体） (https://www.runoob.com/ai-agent/ai-agent-tutorial.html)
- AI（人工智能） (https://www.runoob.com/ai/ai-tutorial.html)
- AI 应用案例 (https://www.runoob.com/ai-application/ai-app-tutorial.html)
- Codex 教程 (https://www.runoob.com/codex/codex-tutorial.html)
- Vibe Coding 教程 (https://www.runoob.com/vibe-coding/vibe-coding-tutorial.html)
- Claude Code (https://www.runoob.com/claude-code/claude-code-tutorial.html)
- OpenCode (https://www.runoob.com/opencode/opencode-tutorial.html)
- Skills（技能） (https://www.runoob.com/skills/skills-tutorial.html)
- Ollama 教程 (https://www.runoob.com/ollama/ollama-tutorial.html)
- Hermes Agent (https://www.runoob.com/hermes-agent/hermes-agent-tutorial.html)
- DeepSeek Harness (https://www.runoob.com/deepseek-harness/deepseek-harness-tutorial.html)
- Pi Agent (https://www.runoob.com/pi-agent/pi-agent-tutorial.html)
- AI 数学基础 (https://www.runoob.com/ai-math/ai-math-tutorial.html)
- TensorFlow 教程 (https://www.runoob.com/tensorflow/tensorflow-tutorial.html)
- PyTorch 教程 (https://www.runoob.com/pytorch/pytorch-tutorial.html)
- Scikit-learn 教程 (https://www.runoob.com/sklearn/sklearn-tutorial.html)
- 机器 教程 (https://www.runoob.com/ml/ml-tutorial.html)
- LangChain (https://www.runoob.com/langchain/langchain-tutorial.html)
- 自然语言处理 NLP (https://www.runoob.com/nlp/nlp-tutorial.html)
- OpenCV 教程 (https://www.runoob.com/opencv/opencv-tutorial.html)
- Selenium 教程 (https://www.runoob.com/selenium/selenium-tutorial.html)
- Playwright 教程 (https://www.runoob.com/playwright/playwright-tutorial.html)

-  前端开发 (javascript:void(0);)- HTML 教程 (https://www.runoob.com/html/html-tutorial.html)
- HTML5 教程 (https://www.runoob.com/html/html5-intro.html)
- CSS 教程 (https://www.runoob.com/css/css-tutorial.html)
- CSS3 教程 (https://www.runoob.com/css3/css3-tutorial.html)
- JavaScript 教程 (https://www.runoob.com/js/js-tutorial.html)
- HTML DOM 教程 (https://www.runoob.com/htmldom/htmldom-tutorial.html)
- TypeScript 教程 (https://www.runoob.com/typescript/ts-tutorial.html)
- AJAX 教程 (https://www.runoob.com/ajax/ajax-tutorial.html)
- JSON 教程 (https://www.runoob.com/json/json-tutorial.html)
- Tailwind CSS 教程 (https://www.runoob.com/tailwindcss/tailwindcss-tutorial.html)
- Bootstrap4 教程 (https://www.runoob.com/bootstrap4/bootstrap4-tutorial.html)
- Bootstrap5 教程 (https://www.runoob.com/bootstrap5/bootstrap5-tutorial.html)
- Bootstrap6 教程 (https://www.runoob.com/bootstrap6/bootstrap6-tutorial.html)
- Foundation 教程 (https://www.runoob.com/foundation/foundation-tutorial.html)
- Vue.js 教程 (https://www.runoob.com/vue2/vue-tutorial.html)
- Vue3 教程 (https://www.runoob.com/vue3/vue3-tutorial.html)
- React 教程 (https://www.runoob.com/react/react-tutorial.html)
- Next.js 教程 (https://www.runoob.com/nextjs/nextjs-tutorial.html)
- Three.js 教程 (https://www.runoob.com/threejs/threejs-tutorial.html)
- AngularJS 教程 (https://www.runoob.com/angularjs/angularjs-tutorial.html)
- Angular 教程 (https://www.runoob.com/angularjs2/angularjs2-tutorial.html)
- jQuery 教程 (https://www.runoob.com/jquery/jquery-tutorial.html)
- jQuery UI 教程 (https://www.runoob.com/jqueryui/jqueryui-tutorial.html)
- jQuery EasyUI 教程 (https://www.runoob.com/jeasyui/jqueryeasyui-tutorial.html)
- ECharts 教程 (https://www.runoob.com/echarts/echarts-tutorial.html)
- Chart.js 教程 (https://www.runoob.com/chartjs/chartjs-tutorial.html)
- Highcharts 教程 (https://www.runoob.com/highcharts/highcharts-tutorial.html)
- Google 地图 教程 (https://www.runoob.com/googleapi/google-maps-basic.html)
- SVG 教程 (https://www.runoob.com/svg/svg-tutorial.html)
- Font Awesome 教程 (https://www.runoob.com/font-awesome/fontawesome-tutorial.html)

-  后端开发 (javascript:void(0);)- Node.js 教程 (https://www.runoob.com/nodejs/nodejs-tutorial.html)
- Electron 教程 (https://www.runoob.com/electron/electron-tutorial.html)
- PHP 教程 (https://www.runoob.com/php/php-tutorial.html)
- Java 教程 (https://www.runoob.com/java/java-tutorial.html)
- Go 教程 (https://www.runoob.com/go/go-tutorial.html)
- Rust 教程 (https://www.runoob.com/rust/rust-tutorial.html)
- C# 教程 (https://www.runoob.com/csharp/csharp-tutorial.html)
- Unity 教程 (https://www.runoob.com/unity/unity-tutorial.html)
- Servlet 教程 (https://www.runoob.com/servlet/servlet-tutorial.html)
- JSP 教程 (https://www.runoob.com/jsp/jsp-tutorial.html)
- ASP 教程 (https://www.runoob.com/asp/asp-tutorial.html)
- AppML 教程 (https://www.runoob.com/appml/appml-tutorial.html)
- VBScript 教程 (https://www.runoob.com/vbscript/vbscript-tutorial.html)
- Swagger 教程 (https://www.runoob.com/swagger/swagger-tutorial.html)
- RESTful API 教程 (https://www.runoob.com/restfulapi/restful-api-tutorial.html)
- Docker 教程 (https://www.runoob.com/docker/docker-tutorial.html)
- Linux 教程 (https://www.runoob.com/linux/linux-tutorial.html)
- ZooKeeper 教程 (https://www.runoob.com/w3cnote/zookeeper-tutorial.html)

-  数据库 (javascript:void(0);)- SQL 教程 (https://www.runoob.com/sql/sql-tutorial.html)
- MySQL 教程 (https://www.runoob.com/mysql/mysql-tutorial.html)
- PostgreSQL 教程 (https://www.runoob.com/postgresql/postgresql-tutorial.html)
- SQLite 教程 (https://www.runoob.com/sqlite/sqlite-tutorial.html)
- MongoDB 教程 (https://www.runoob.com/mongodb/mongodb-tutorial.html)
- Redis 教程 (https://www.runoob.com/redis/redis-tutorial.html)
- Memcached 教程 (https://www.runoob.com/Memcached/Memcached-tutorial.html)

-  移动开发 (javascript:void(0);)- Android 教程 (https://www.runoob.com/w3cnote/android-tutorial-intro.html)
- Flutter 教程 (https://www.runoob.com/flutter/flutter-tutorial.html)
- Ionic 教程 (https://www.runoob.com/ionic/ionic-tutorial.html)
- jQuery Mobile 教程 (https://www.runoob.com/jquerymobile/jquerymobile-tutorial.html)
- Swift 教程 (https://www.runoob.com/swift/swift-tutorial.html)
- Kotlin 教程 (https://www.runoob.com/kotlin/kotlin-tutorial.html)

-  DevOps / 工程化 (javascript:void(0);)- Git 教程 (https://www.runoob.com/git/git-tutorial.html)
- SVN 教程 (https://www.runoob.com/svn/svn-tutorial.html)
- CMake 教程 (https://www.runoob.com/cmake/cmake-tutorial.html)
- Maven 教程 (https://www.runoob.com/maven/maven-tutorial.html)
- VS Code 教程 (https://www.runoob.com/vscode/vscode-tutorial.html)
- Obsidian 教程 (https://www.runoob.com/obsidian/obsidian-tutorial.html)
- PyCharm 教程 (https://www.runoob.com/pycharm/pycharm-tutorial.html)
- Eclipse 教程 (https://www.runoob.com/eclipse/eclipse-tutorial.html)
- Markdown 教程 (https://www.runoob.com/markdown/md-tutorial.html)
- LaTeX 教程 (https://www.runoob.com/latex/latex-tutorial.html)

-  编程语言 (javascript:void(0);)- C 教程 (https://www.runoob.com/c/c-tutorial.html)
- C++ 教程 (https://www.runoob.com/cplusplus/cpp-tutorial.html)
- Zig 教程 (https://www.runoob.com/zig/zig-tutorial.html)
- Scala 教程 (https://www.runoob.com/scala/scala-tutorial.html)
- Ruby 教程 (https://www.runoob.com/ruby/ruby-tutorial.html)
- Perl 教程 (https://www.runoob.com/perl/perl-tutorial.html)
- Lua 教程 (https://www.runoob.com/lua/lua-tutorial.html)
- Dart 教程 (https://www.runoob.com/dart/dart-tutorial.html)
- 汇编语言 教程 (https://www.runoob.com/assembly/assembly-tutorial.html)
- Verilog 教程 (https://www.runoob.com/w3cnote/verilog-tutorial.html)

-  计算机基础 (javascript:void(0);)- 计算机组成原理 (https://www.runoob.com/computer-organization/computer-organization-tutorial.html)
- 数据结构与算法 (https://www.runoob.com/data-structures/data-structures-tutorial.html)
- C 语言数据结构与算法 (https://www.runoob.com/c-dsa/c-dsa-tutorial.html)
- 设计模式 (https://www.runoob.com/design-pattern/design-pattern-tutorial.html)
- Python 设计模式 (https://www.runoob.com/python-design-pattern/python-design-pattern-tutorial.html)
- 正则表达式 (https://www.runoob.com/regexp/regexp-tutorial.html)
- HTTP 教程 (https://www.runoob.com/http/http-tutorial.html)
- TCP/IP 教程 (https://www.runoob.com/tcpip/tcpip-tutorial.html)
- 网络协议 (https://www.runoob.com/np/np-tutorial.html)
- W3C 教程 (https://www.runoob.com/w3c/w3c-tutorial.html)

-  XML / Web Service (javascript:void(0);)- XML 教程 (https://www.runoob.com/xml/xml-tutorial.html)
- DTD 教程 (https://www.runoob.com/dtd/dtd-tutorial.html)
- XML DOM 教程 (https://www.runoob.com/dom/dom-tutorial.html)
- XSLT 教程 (https://www.runoob.com/xsl/xsl-tutorial.html)
- XPath 教程 (https://www.runoob.com/xpath/xpath-tutorial.html)
- XQuery 教程 (https://www.runoob.com/xquery/xquery-tutorial.html)
- XLink 教程 (https://www.runoob.com/xlink/xlink-tutorial.html)
- XPointer 教程 (https://www.runoob.com/xlink/xlink-tutorial.html)
- XML Schema 教程 (https://www.runoob.com/schema/schema-tutorial.html)
- XSL-FO 教程 (https://www.runoob.com/xslfo/xslfo-tutorial.html)
- Web Service 教程 (https://www.runoob.com/webservices/webservices-tutorial.html)
- WSDL 教程 (https://www.runoob.com/wsdl/wsdl-tutorial.html)
- SOAP 教程 (https://www.runoob.com/soap/soap-tutorial.html)
- RSS 教程 (https://www.runoob.com/rss/rss-tutorial.html)
- RDF 教程 (https://www.runoob.com/rdf/rdf-tutorial.html)

-  .NET (javascript:void(0);)- ASP.NET 教程 (https://www.runoob.com/aspnet/aspnet-tutorial.html)
- MVC 教程 (https://www.runoob.com/aspnet/mvc-intro.html)
- Razor 教程 (https://www.runoob.com/aspnet/razor-intro.html)
- Web Forms 教程 (https://www.runoob.com/aspnet/aspnet-intro.html)
- Web Pages 教程 (https://www.runoob.com/aspnet/webpages-intro.html)
- PowerShell 教程 (https://www.runoob.com/powershell/powershell-tutorial.html)

-  网站建设 (javascript:void(0);)- 网站建设指南 (https://www.runoob.com/web/web-buildingprimer.html)
- 浏览器信息 (https://www.runoob.com/browsers/browser-information.html)
- 网站主机教程 (https://www.runoob.com/hosting/hosting-tutorial.html)
- 网站品质 (https://www.runoob.com/quality/quality-tutorial.html)



    






    
   








    
        
            
                [图片: ]
            
            字节 Coding Plan
        
        
            限时 9.9 元起，支持 Deepseek-V4、GLM-5.3、Doubao-Seed-Evolving、Kimi-K3。
        
     (https://www.volcengine.com/activity/codingplan?utm_campaign=hw&utm_content=hw&utm_medium=devrel_tool_web&utm_source=OWO&utm_term=runoob)

    
       

    

    
        
            
                [图片: ]
            
            Trae
        
        
            AI 原生开发环境，让编程更高效。新用户注册赠2500积分，管理项目，也交付成果。
        
     (https://www.trae.cn/sem/?utm_source=advertising&utm_medium=runoob_ug_cpa&utm_term=hw_trae_runoob)





  
        
            Advertisement (javascript:void(0);)


        















       在线实例


       &middot;HTML 实例 (/html/html-examples.html)


       &middot;CSS 实例 (/css/css-examples.html)


       &middot;JavaScript 实例 (/js/js-examples.html)


       &middot;Ajax 实例 (/ajx/ajax-examples.html)


       &middot;jQuery 实例 (/jquery/jquery-examples.html)


       &middot;XML 实例 (/xml/xml-examples.html)


       &middot;Java 实例 (/java/java-examples.html)





      字符集&工具


       &middot; HTML 字符集设置 (/charsets/html-charsets.html)


       &middot; HTML ASCII 字符集 (/tags/html-ascii.html)


       &middot; JS 混淆/加密 (https://www.jyshare.com/front-end/6939/)


       &middot; PNG/JPEG 图片压缩 (https://www.jyshare.com/front-end/6232/)


       &middot; HTML 拾色器 (/tags/html-colorpicker.html)


       &middot; JSON 格式化工具 (https://www.jyshare.com/front-end/53)


       &middot; 随机数生成器 (https://www.jyshare.com/front-end/6680/)




       最新更新


              &middot;

                RDKit 速查表               (https://www.runoob.com/rdkit/rdkit-cheatsheet.html)


              &middot;

                RDKit 综合项目...               (https://www.runoob.com/rdkit/rdkit-project.html)


              &middot;

                RDKit 分子库检索               (https://www.runoob.com/rdkit/rdkit-database-search.html)


              &middot;

                RDKit 药效团               (https://www.runoob.com/rdkit/rdkit-pharmacophore.html)


              &middot;

                RDKit 芳香性模型               (https://www.runoob.com/rdkit/rdkit-aromaticity.html)


              &middot;

                RDKit 力场与构象               (https://www.runoob.com/rdkit/rdkit-forcefield.html)


              &middot;

                RDKit 立体化学               (https://www.runoob.com/rdkit/rdkit-stereochemistry.html)




       站点信息


       &middot;
       意见反馈 (mailto:admin@runoob.com)


       &middot;
      免责声明 (/disclaimer)


       &middot;
       关于我们 (/aboutus)


       &middot;
       写给初学者 (/for-beginner-developers)


       &middot; 文章归档 (/archives)











            菜鸟工具
            www.jyshare.com

          &rsaquo;
         (https://www.jyshare.com)

          [图片: 微信二维码]

            关注微信
            扫码关注公众号














     Copyright &copy; 2013-2026    菜鸟教程 (//www.runoob.com/)
    runoob.com (//www.runoob.com/) All Rights Reserved. 备案号：闽ICP备15012807号-1 (https://beian.miit.gov.cn/)







     (javascript:void(0))


     (javascript:void(0))



     (javascript:void(0))
