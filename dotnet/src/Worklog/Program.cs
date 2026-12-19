using Worklog;

var settings = Settings.FromEnvironment(Environment.GetEnvironmentVariable);

// `worklog set-plan ...` は運用コマンドを動かして終わる (サーバーは待ち受けない)
if (args is ["set-plan", .. var rest]) return SetPlan.Run(settings, rest, Console.Out, Console.Error);

App.Build(settings).Run();
return 0;
