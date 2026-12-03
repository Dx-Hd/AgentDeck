// Build with Windows .NET Framework csc.exe /nologo /optimize+ /target:exe /platform:anycpu /out:AgentDeck.ProjectJob.exe ProjectJob.cs
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class ProjectJob
{
    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinimumWorkingSet, MaximumWorkingSet;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct IoCounters { public ulong Reads, Writes, Other, ReadBytes, WrittenBytes, OtherBytes; }
    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public BasicLimits Basic;
        public IoCounters Io;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Accounting
    {
        public long User, Kernel, PeriodUser, PeriodKernel;
        public uint PageFaults, TotalProcesses, ActiveProcesses, Terminated;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Startup
    {
        public uint Size;
        public IntPtr Reserved, Desktop, Title;
        public uint X, Y, Width, Height, XChars, YChars, Fill, Flags;
        public ushort Show, ReservedBytes;
        public IntPtr ReservedData, Input, Output, Error;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Child { public IntPtr Process, Thread; public uint Id, ThreadId; }

    [DllImport("kernel32.dll", SetLastError=true)] private static extern IntPtr CreateJobObjectW(IntPtr attributes, IntPtr name);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits info, uint size);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting info, uint size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] private static extern bool CreateProcessW(
        string app, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes,
        bool inherit, uint flags, IntPtr environment, string cwd, ref Startup startup, out Child child);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool all, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] private static extern IntPtr CreateFileW(
        string name,uint access,uint share,IntPtr attributes,uint disposition,uint flags,IntPtr template);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);

    private static void Check(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }

    // Quote for CreateProcess/CommandLineToArgvW. No arguments are interpreted by a command shell.
    private static void AppendArgument(StringBuilder line,string argument)
    {
        if (line.Length>0) line.Append(' ');
        line.Append('"');
        int slashes=0;
        foreach (char character in argument)
        {
            if (character=='\\') { slashes++; continue; }
            if (character=='"') line.Append('\\',slashes*2+1);
            else line.Append('\\',slashes);
            line.Append(character); slashes=0;
        }
        line.Append('\\',slashes*2).Append('"');
    }

    private static int Run(uint owner,string[] args)
    {
        IntPtr parent=OpenProcess(0x00100000,false,owner);
        Check(parent!=IntPtr.Zero);
        IntPtr job=IntPtr.Zero, input=IntPtr.Zero;
        Child child=new Child();
        bool assigned=false;
        var cancel=new ManualResetEvent(false);
        var monitor=new Thread(delegate() {
            try { Console.OpenStandardInput().ReadByte(); } catch (IOException) {}
            cancel.Set();
        });
        monitor.IsBackground=true; monitor.Start();
        try
        {
            job=CreateJobObjectW(IntPtr.Zero,IntPtr.Zero); Check(job!=IntPtr.Zero);
            var limits=new ExtendedLimits();
            limits.Basic.Flags=0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, with no breakaway permission.
            Check(SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(ExtendedLimits))));
            if (cancel.WaitOne(0)) return 125;
            input=CreateFileW("NUL",0x80000000,3,IntPtr.Zero,3,0,IntPtr.Zero);
            Check(input!=new IntPtr(-1));
            var start=new Startup();
            start.Size=(uint)Marshal.SizeOf(typeof(Startup)); start.Flags=0x100; // STARTF_USESTDHANDLES
            start.Input=input; start.Output=GetStdHandle(-11); start.Error=GetStdHandle(-12);
            Check(SetHandleInformation(start.Input,1,1)); Check(SetHandleInformation(start.Output,1,1)); Check(SetHandleInformation(start.Error,1,1));
            var command=new StringBuilder();
            for (int i=1;i<args.Length;i++) AppendArgument(command,args[i]);
            // Suspend before the first instruction, so even a fast process spawning a detached child is covered.
            Check(CreateProcessW(args[1],command,IntPtr.Zero,IntPtr.Zero,true,0x08000004,IntPtr.Zero,Environment.CurrentDirectory,ref start,out child));
            Check(AssignProcessToJobObject(job,child.Process)); assigned=true;
            Check(ResumeThread(child.Thread)!=UInt32.MaxValue);
            var handles=new IntPtr[]{child.Process,parent,cancel.SafeWaitHandle.DangerousGetHandle()};
            uint reason=WaitForMultipleObjects((uint)handles.Length,handles,false,UInt32.MaxValue);
            Check(reason!=UInt32.MaxValue);
            if (reason!=0) return 125;
            uint exit; Check(GetExitCodeProcess(child.Process,out exit)); return unchecked((int)exit);
        }
        finally
        {
            if (assigned)
            {
                TerminateJobObject(job,125);
                Accounting info;
                for (int i=0;i<200 && QueryInformationJobObject(job,1,out info,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero) && info.ActiveProcesses>0;i++) Thread.Sleep(10);
            }
            else if (child.Process!=IntPtr.Zero) TerminateProcess(child.Process,125);
            if (job!=IntPtr.Zero) CloseHandle(job);
            if (child.Thread!=IntPtr.Zero) CloseHandle(child.Thread);
            if (child.Process!=IntPtr.Zero) CloseHandle(child.Process);
            if (input!=IntPtr.Zero && input!=new IntPtr(-1)) CloseHandle(input);
            CloseHandle(parent);
            GC.KeepAlive(cancel);
        }
    }

    public static int Main(string[] args)
    {
        try
        {
            uint owner;
            if (args.Length<2 || !UInt32.TryParse(args[0],out owner) || !Path.IsPathRooted(args[1])) throw new ArgumentException("Invalid command parameters.");
            return Run(owner,args);
        }
        catch (Exception error) { Console.Error.WriteLine("AgentDeck Project Job: "+error.Message); return 125; }
    }
}
