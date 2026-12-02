import android.os.SystemClock;
import android.view.*;

public class Gesture {
    static Object manager;
    static java.lang.reflect.Method inject;
    static long down;
    static void touch(int action, float... points) throws Exception {
        int count = points.length / 2;
        MotionEvent.PointerProperties[] properties = new MotionEvent.PointerProperties[count];
        MotionEvent.PointerCoords[] coords = new MotionEvent.PointerCoords[count];
        for(int i=0;i<count;i++){
            properties[i]=new MotionEvent.PointerProperties();
            properties[i].id=i;
            properties[i].toolType=MotionEvent.TOOL_TYPE_FINGER;
            coords[i]=new MotionEvent.PointerCoords();
            coords[i].x=points[2*i];
            coords[i].y=points[2*i+1];
            coords[i].pressure=1;
            coords[i].size=1;
        }
        MotionEvent event=MotionEvent.obtain(down,SystemClock.uptimeMillis(),action,count,properties,coords,0,0,1,1,0,0,InputDevice.SOURCE_TOUCHSCREEN,0);
        try {
            if (!(Boolean)inject.invoke(manager,event,2)) throw new IllegalStateException("MotionEvent injection failed");
        } finally { event.recycle(); }
    }
    static void swipe(float x,float y,float endX,float endY,int hold,int milliseconds) throws Exception {
        down=SystemClock.uptimeMillis();
        touch(MotionEvent.ACTION_DOWN,x,y);
        Thread.sleep(hold);
        for(int i=1;i<=12;i++){
            Thread.sleep(milliseconds/12);
            touch(MotionEvent.ACTION_MOVE,x+(endX-x)*i/12,y+(endY-y)*i/12);
        }
        touch(MotionEvent.ACTION_UP,endX,endY);
    }
    public static void main(String[] args) throws Exception {
        Class<?> cls;
        try { cls=Class.forName("android.hardware.input.InputManagerGlobal"); }
        catch(ClassNotFoundException e) { cls=Class.forName("android.hardware.input.InputManager"); }
        manager=cls.getMethod("getInstance").invoke(null);
        inject=cls.getMethod("injectInputEvent",InputEvent.class,int.class);
        if(args[0].equals("pinch")){
            down=SystemClock.uptimeMillis();
            touch(0,130,420);
            touch(5|(1<<8),130,420,410,420);
            for(int i=1;i<=8;i++){
                Thread.sleep(22);
                touch(2,130+i*12,420,410-i*12,420);
            }
            touch(6|(1<<8),226,420,314,420);
            touch(1,226,420);
            Thread.sleep(30);
            swipe(445,660,90,285,0,230);
        } else if(args[0].equals("double")){
            swipe(265,250,290,730,0,120);
            Thread.sleep(30);
            swipe(450,675,90,285,0,230);
        } else {
            swipe(450,675,90,285,Integer.parseInt(args[0]),680);
        }
    }
}
